// TdsRegistersService (P7 unit F20): the two TDS registers of one date range. Serves:
// - "sales/purchase registers" (US-607): TDS deducted from vendors on bills, and TDS withheld by customers on
//   receipts, each totalling to the documents;
// - "credit/debit treatment": a vendor credit note counts negative, as in the purchase VAT register;
// - "exports and audit": export() writes tax.tds_register.exported; the GET reads stay READ_ONLY;
// - "amounts are exact": money stays text and decimal.js, never Number().
// Bills and receipts are entity-owned (scoped(scope)); withholding_codes is tenant-level (tenant_id only).
import {
  basisPointsToPercent,
  type TdsRegister,
  type TdsRegisterDto,
  type TdsRegisterQuery,
  type TdsRegisterRow,
} from '@bos/contracts';
import {
  customers,
  payments,
  scoped,
  vendorBillLines,
  vendorBills,
  vendors,
  withholdingCodes,
} from '@bos/db';
import { parseDecimal, toNpr, type Dec } from '@bos/money-rules';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, between, eq, gt, inArray, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { principal, type Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import {
  READ_ONLY,
  requestTx,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';

/** Bills whose TDS counts: approved and onward, never voided, rejected or still in approval (as the VAT register). */
const TDS_BILL_STATUSES = ['approved', 'partially_paid', 'paid'] as const;

/** Who is calling the register routes, read from the request store; same body as WithholdingCodesCaller. */
@Injectable()
export class TdsRegistersCaller {
  current(): { scope: TxScope; actor: Actor; principal: Principal } {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}

@Injectable()
export class TdsRegistersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: TdsRegistersCaller,
    private readonly audit: AuditService,
  ) {}

  /** One register for the range, read-only (the GET routes). */
  register(register: TdsRegister, query: TdsRegisterQuery): Promise<TdsRegisterDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => await readRegister(tx, scope, register, query),
      READ_ONLY,
    );
  }

  /** The same register for a CSV, with its tax.tds_register.exported audit row in the same transaction. */
  export(register: TdsRegister, query: TdsRegisterQuery): Promise<TdsRegisterDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const dto = await readRegister(tx, scope, register, query);
      await this.audit.record(tx, {
        action: 'tax.tds_register.exported',
        entityType: 'withholding_codes',
        entityId: `${register}:${query.from}:${query.to}`,
        after: {
          register,
          from: query.from,
          to: query.to,
          rows: dto.rows.length,
          totalTdsNpr: dto.totalTdsNpr,
        },
      });
      return dto;
    });
  }
}

async function readRegister(
  tx: DbTransaction,
  scope: TxScope,
  register: TdsRegister,
  query: TdsRegisterQuery,
): Promise<TdsRegisterDto> {
  const rows =
    register === 'deducted' ? await deducted(tx, scope, query) : await withheld(tx, scope, query);
  const [example] = await tx
    .select({ id: withholdingCodes.id })
    .from(withholdingCodes)
    .where(and(eq(withholdingCodes.tenantId, scope.tenantId), eq(withholdingCodes.isExample, true)))
    .limit(1);
  return {
    from: query.from,
    to: query.to,
    rows,
    totalBaseNpr: sum(rows.map((row) => row.baseNpr)).toFixed(2),
    totalTdsNpr: sum(rows.map((row) => row.tdsNpr)).toFixed(2),
    reviewed: example === undefined,
  };
}

/** One row per (bill, code) with TDS, by invoice date, document number and bill id. */
async function deducted(
  tx: DbTransaction,
  scope: TxScope,
  query: TdsRegisterQuery,
): Promise<TdsRegisterRow[]> {
  const filters: SQL[] = [
    inArray(vendorBills.status, [...TDS_BILL_STATUSES]),
    between(vendorBills.invoiceDate, query.from, query.to),
    gt(vendorBillLines.tdsAmount, '0'),
  ];
  if (query.withholdingCodeId !== undefined)
    filters.push(eq(vendorBillLines.withholdingCodeId, query.withholdingCodeId));
  if (query.partyId !== undefined) filters.push(eq(vendorBills.vendorId, query.partyId));
  const lines = await tx
    .select({
      billId: vendorBills.id,
      kind: vendorBills.kind,
      number: vendorBills.number,
      vendorInvoiceNo: vendorBills.vendorInvoiceNo,
      invoiceDate: vendorBills.invoiceDate,
      currency: vendorBills.currency,
      fxRate: vendorBills.fxRate,
      vendorId: vendors.id,
      legalName: vendors.legalName,
      pan: vendors.pan,
      netAmount: vendorBillLines.netAmount,
      tdsAmount: vendorBillLines.tdsAmount,
      code: withholdingCodes.code,
      rateBp: withholdingCodes.rateBp,
      codeId: withholdingCodes.id,
    })
    .from(vendorBillLines)
    .innerJoin(
      vendorBills,
      and(
        eq(vendorBills.tenantId, vendorBillLines.tenantId),
        eq(vendorBills.organizationId, vendorBillLines.organizationId),
        eq(vendorBills.id, vendorBillLines.vendorBillId),
      ),
    )
    .innerJoin(
      vendors,
      and(eq(vendors.tenantId, vendorBills.tenantId), eq(vendors.id, vendorBills.vendorId)),
    )
    .innerJoin(
      withholdingCodes,
      and(
        eq(withholdingCodes.tenantId, vendorBillLines.tenantId),
        eq(withholdingCodes.id, vendorBillLines.withholdingCodeId),
      ),
    )
    .where(scoped(scope).where(vendorBills, and(...filters)))
    .orderBy(asc(vendorBillLines.vendorBillId), asc(vendorBillLines.lineNo));

  const groups = new Map<string, { line: (typeof lines)[number]; net: Dec; tds: Dec }>();
  for (const line of lines) {
    const key = `${line.billId}:${line.codeId}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, {
        line,
        net: parseDecimal(line.netAmount),
        tds: parseDecimal(line.tdsAmount),
      });
    } else {
      group.net = group.net.plus(parseDecimal(line.netAmount));
      group.tds = group.tds.plus(parseDecimal(line.tdsAmount));
    }
  }
  const rows = [...groups.values()].map(({ line, net, tds }): TdsRegisterRow => {
    const sign = line.kind === 'vendor_credit_note' ? -1 : 1;
    const rate = line.currency === 'NPR' ? undefined : line.fxRate;
    return {
      date: line.invoiceDate,
      party: { id: line.vendorId, name: line.legalName },
      pan: line.pan,
      documentNumber: line.number ?? line.vendorInvoiceNo,
      withholdingCode: line.code,
      ratePercent: basisPointsToPercent(line.rateBp),
      baseNpr: toNpr(net, line.currency, rate).times(sign).toFixed(2),
      tdsNpr: toNpr(tds, line.currency, rate).times(sign).toFixed(2),
      paidNpr: '0.00',
      sourceType: 'vendor_bill',
      sourceId: line.billId,
    };
  });
  return rows.sort(
    (a, b) =>
      compare(a.date, b.date) ||
      compare(a.documentNumber, b.documentNumber) ||
      compare(a.sourceId, b.sourceId),
  );
}

/** One row per verified receipt with TDS, by received date, number and id. */
async function withheld(
  tx: DbTransaction,
  scope: TxScope,
  query: TdsRegisterQuery,
): Promise<TdsRegisterRow[]> {
  const filters: SQL[] = [
    eq(payments.status, 'verified'),
    gt(payments.tdsWithheld, '0'),
    between(payments.receivedOn, query.from, query.to),
  ];
  if (query.withholdingCodeId !== undefined)
    filters.push(eq(payments.withholdingCodeId, query.withholdingCodeId));
  if (query.partyId !== undefined) filters.push(eq(payments.customerPartyId, query.partyId));
  const receipts = await tx
    .select({
      id: payments.id,
      number: payments.number,
      receivedOn: payments.receivedOn,
      customerPartyId: payments.customerPartyId,
      settlesNpr: payments.settlesNpr,
      tdsNpr: payments.tdsNpr,
      legalName: customers.legalName,
      panVatNo: customers.panVatNo,
      code: withholdingCodes.code,
      rateBp: withholdingCodes.rateBp,
    })
    .from(payments)
    .leftJoin(
      customers,
      and(eq(customers.tenantId, payments.tenantId), eq(customers.id, payments.customerPartyId)),
    )
    .leftJoin(
      withholdingCodes,
      and(
        eq(withholdingCodes.tenantId, payments.tenantId),
        eq(withholdingCodes.id, payments.withholdingCodeId),
      ),
    )
    .where(scoped(scope).where(payments, and(...filters)))
    .orderBy(asc(payments.receivedOn), asc(payments.number), asc(payments.id));
  return receipts.map((r): TdsRegisterRow => {
    if (r.tdsNpr === null || r.settlesNpr === null || r.customerPartyId === null) {
      throw new Error(`verified payment ${r.id} has no NPR snapshot`);
    }
    return {
      date: r.receivedOn,
      party: { id: r.customerPartyId, name: r.legalName ?? '' },
      pan: r.panVatNo ?? null,
      documentNumber: r.number ?? '',
      withholdingCode: r.code ?? '',
      ratePercent: r.rateBp === null ? '' : basisPointsToPercent(r.rateBp),
      baseNpr: parseDecimal(r.settlesNpr).toFixed(2),
      tdsNpr: parseDecimal(r.tdsNpr).toFixed(2),
      paidNpr: '0.00',
      sourceType: 'payment',
      sourceId: r.id,
    };
  });
}

function sum(values: readonly string[]): Dec {
  return values.reduce((total, value) => total.plus(parseDecimal(value)), parseDecimal('0'));
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
