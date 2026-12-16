import {
  SALES_VAT_REGISTER_KINDS,
  VatReturnFiguresSchema,
  type TaxPaymentKind,
  type TaxReturnDto,
  type TaxReturnFigures,
  type TaxReturnTieOut,
} from '@bos/contracts';
import {
  fiscalPeriods,
  glAccountRoles,
  glBooks,
  invoices,
  journalLines,
  journals,
  scoped,
  taxCodes,
  taxPayments,
  taxReturns,
  vendorBillLines,
  vendorBills,
  payouts,
  type TaxReturnRow,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, asc, between, desc, eq, inArray, ne, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { readSetting } from '../../../platform/settings/settings.service';
import type { BillLineInput } from '../../gl/loaders/bill-npr';
import { vatReturnFigures, type VatPurchaseDoc, type VatSalesDoc } from './vat-figures';

export interface VatPeriod {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  fiscalYearId: string;
}

/** Bills whose input VAT counts (the list of vendor-bills.service.ts:212). */
const PURCHASE_VAT_STATUSES = ['approved', 'partially_paid', 'paid'] as const;

const zero = (value: string | null | undefined) => new Dec(value ?? '0');

@Injectable()
export class TaxReturnReader {
  async period(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
  ): Promise<VatPeriod | undefined> {
    const [row] = await tx
      .select({
        id: fiscalPeriods.id,
        name: fiscalPeriods.name,
        startDate: fiscalPeriods.startDate,
        endDate: fiscalPeriods.endDate,
        fiscalYearId: fiscalPeriods.fiscalYearId,
      })
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, periodId)))
      .limit(1);
    return row;
  }

  async salesDocs(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<VatSalesDoc[]> {
    const rows = await tx
      .select({
        kind: invoices.kind,
        taxable: invoices.taxableVatAmount,
        vat: invoices.taxAmount,
        exempt: invoices.exemptAmount,
        zeroRated: invoices.zeroRatedAmount,
        fxRate: invoices.fxRate,
        amountNpr: invoices.amountNpr,
      })
      .from(invoices)
      .where(
        scoped(scope).where(
          invoices,
          and(
            eq(invoices.status, 'issued'),
            inArray(invoices.kind, [...SALES_VAT_REGISTER_KINDS]),
            between(sql`coalesce(${invoices.taxPeriodDate}, ${invoices.issueDate})`, from, to),
          ),
        ),
      )
      .orderBy(asc(invoices.issueDate), asc(invoices.number), asc(invoices.id));
    return rows.map((row) => ({
      kind: row.kind as VatSalesDoc['kind'],
      taxable: row.taxable ?? '0.00',
      vat: row.vat ?? '0.00',
      exempt: row.exempt ?? '0.00',
      zeroRated: row.zeroRated ?? '0.00',
      fxRate: row.fxRate!,
      amountNpr: row.amountNpr!,
    }));
  }

  async purchaseDocs(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<VatPurchaseDoc[]> {
    const bills = await tx
      .select({
        id: vendorBills.id,
        kind: vendorBills.kind,
        currency: vendorBills.currency,
        fxRate: vendorBills.fxRate,
        payableTotalNpr: vendorBills.payableTotalNpr,
        tdsTotal: vendorBills.tdsTotal,
      })
      .from(vendorBills)
      .where(
        scoped(scope).where(
          vendorBills,
          and(
            inArray(vendorBills.status, [...PURCHASE_VAT_STATUSES]),
            between(
              sql`coalesce(${vendorBills.taxPeriodDate}, ${vendorBills.invoiceDate})`,
              from,
              to,
            ),
          ),
        ),
      )
      .orderBy(asc(vendorBills.invoiceDate), asc(vendorBills.vendorInvoiceNo), asc(vendorBills.id));
    if (bills.length === 0) return [];
    const ids = bills.map((bill) => bill.id);
    const lines = await tx
      .select({
        id: vendorBillLines.id,
        vendorBillId: vendorBillLines.vendorBillId,
        lineNo: vendorBillLines.lineNo,
        taxCodeId: vendorBillLines.taxCodeId,
        withholdingCodeId: vendorBillLines.withholdingCodeId,
        netAmount: vendorBillLines.netAmount,
        vatAmount: vendorBillLines.vatAmount,
        tdsAmount: vendorBillLines.tdsAmount,
        creditable: taxCodes.creditable,
      })
      .from(vendorBillLines)
      .innerJoin(
        taxCodes,
        and(
          eq(taxCodes.tenantId, vendorBillLines.tenantId),
          eq(taxCodes.id, vendorBillLines.taxCodeId),
        ),
      )
      .where(scoped(scope).where(vendorBillLines, inArray(vendorBillLines.vendorBillId, ids)))
      .orderBy(asc(vendorBillLines.vendorBillId), asc(vendorBillLines.lineNo));
    const byBill = new Map<string, BillLineInput[]>();
    for (const line of lines) {
      const input: BillLineInput = {
        lineId: line.id,
        accountId: null,
        projectId: null,
        costCenterId: null,
        taxCodeId: line.taxCodeId,
        withholdingCodeId: line.withholdingCodeId,
        net: line.netAmount,
        vat: line.vatAmount,
        creditable: line.creditable,
        tds: line.tdsAmount,
      };
      const list = byBill.get(line.vendorBillId) ?? [];
      list.push(input);
      byBill.set(line.vendorBillId, list);
    }
    return bills.map((bill) => ({
      kind: bill.kind,
      currency: bill.currency,
      fxRate: bill.fxRate,
      payableTotalNpr: bill.payableTotalNpr,
      tdsTotal: bill.tdsTotal,
      lines: byBill.get(bill.id) ?? [],
    }));
  }

  async figures(tx: DbTransaction, scope: TxScope, period: VatPeriod) {
    const [prev] = await tx
      .select({ id: fiscalPeriods.id })
      .from(fiscalPeriods)
      .where(
        scoped(scope).where(fiscalPeriods, sql`${fiscalPeriods.endDate} < ${period.startDate}`),
      )
      .orderBy(desc(fiscalPeriods.endDate))
      .limit(1);
    let broughtForwardNpr = '0.00';
    if (prev !== undefined) {
      const [filed] = await tx
        .select({ figures: taxReturns.figures })
        .from(taxReturns)
        .where(
          scoped(scope).where(
            taxReturns,
            and(
              eq(taxReturns.kind, 'vat'),
              eq(taxReturns.fiscalPeriodId, prev.id),
              eq(taxReturns.status, 'filed'),
            ),
          ),
        )
        .orderBy(desc(taxReturns.revision))
        .limit(1);
      broughtForwardNpr = filed?.figures?.carryForwardNpr ?? '0.00';
    }
    const sales = await this.salesDocs(tx, scope, period.startDate, period.endDate);
    const purchases = await this.purchaseDocs(tx, scope, period.startDate, period.endDate);
    return vatReturnFigures({ sales, purchases, broughtForwardNpr });
  }

  async booksState(tx: DbTransaction, scope: TxScope): Promise<'setup' | 'trial' | 'live'> {
    const [book] = await tx
      .select({ state: glBooks.state })
      .from(glBooks)
      .where(scoped(scope).where(glBooks))
      .limit(1);
    return book?.state ?? 'setup';
  }

  async ledgerVat(
    tx: DbTransaction,
    scope: TxScope,
    period: VatPeriod,
  ): Promise<TaxReturnTieOut | null> {
    const [book] = await tx
      .select({ state: glBooks.state, generation: glBooks.currentGeneration })
      .from(glBooks)
      .where(scoped(scope).where(glBooks))
      .limit(1);
    if (book === undefined || book.state === 'setup') return null;
    const roleAccounts = async (roleKey: string) => {
      const rows = await tx
        .select({ id: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(scoped(scope).where(glAccountRoles, eq(glAccountRoles.roleKey, roleKey)));
      return [...new Set(rows.map((row) => row.id))];
    };
    const outIds = await roleAccounts('vat_output');
    const inIds = await roleAccounts('vat_input');
    const totals = async (accountIds: string[]) => {
      if (accountIds.length === 0) {
        return { debit: new Dec(0), credit: new Dec(0) };
      }
      const [row] = await tx
        .select({
          debit: sql<string>`coalesce(sum(${journalLines.debitNpr}), 0)`,
          credit: sql<string>`coalesce(sum(${journalLines.creditNpr}), 0)`,
        })
        .from(journalLines)
        .innerJoin(
          journals,
          and(
            eq(journals.tenantId, journalLines.tenantId),
            eq(journals.organizationId, journalLines.organizationId),
            eq(journals.id, journalLines.journalId),
          ),
        )
        .where(
          scoped(scope).where(
            journalLines,
            and(
              eq(journalLines.generation, book.generation),
              inArray(journalLines.glAccountId, accountIds),
              between(journalLines.accountingDate, period.startDate, period.endDate),
              ne(journals.sourceType, 'tax_return'),
            ),
          ),
        );
      return { debit: zero(row?.debit), credit: zero(row?.credit) };
    };
    const out = await totals(outIds);
    const input = await totals(inIds);
    return {
      ledgerOutputVatNpr: out.credit.minus(out.debit).toFixed(2),
      ledgerInputVatNpr: input.debit.minus(input.credit).toFixed(2),
    };
  }

  async paidNpr(
    tx: DbTransaction,
    scope: TxScope,
    kind: TaxPaymentKind,
    periodId: string,
  ): Promise<string> {
    const [row] = await tx
      .select({ total: sql<string>`coalesce(sum(${taxPayments.amount}), 0)` })
      .from(taxPayments)
      .innerJoin(
        payouts,
        and(
          eq(payouts.tenantId, taxPayments.tenantId),
          eq(payouts.organizationId, taxPayments.organizationId),
          eq(payouts.id, taxPayments.payoutId),
        ),
      )
      .where(
        scoped(scope).where(
          taxPayments,
          and(
            eq(taxPayments.kind, kind),
            eq(taxPayments.fiscalPeriodId, periodId),
            eq(payouts.status, 'confirmed'),
          ),
        ),
      );
    return zero(row?.total).toFixed(2);
  }

  async toDtos(
    tx: DbTransaction,
    scope: TxScope,
    rows: readonly TaxReturnRow[],
    withTieOut: boolean,
  ): Promise<TaxReturnDto[]> {
    if (rows.length === 0) return [];
    const periodIds = [...new Set(rows.map((row) => row.fiscalPeriodId))];
    const periodRows = await tx
      .select({
        id: fiscalPeriods.id,
        name: fiscalPeriods.name,
        startDate: fiscalPeriods.startDate,
        endDate: fiscalPeriods.endDate,
        fiscalYearId: fiscalPeriods.fiscalYearId,
      })
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, inArray(fiscalPeriods.id, periodIds)));
    const periods = new Map<string, VatPeriod>(periodRows.map((p) => [p.id, p]));
    const [example] = await tx
      .select({ id: taxCodes.id })
      .from(taxCodes)
      .where(and(eq(taxCodes.tenantId, scope.tenantId), eq(taxCodes.isExample, true)))
      .limit(1);
    const filingEnabled = (await readSetting(tx, scope, 'tax.vat_filing_enabled')).value === true;
    const out: TaxReturnDto[] = [];
    for (const row of rows) {
      const period = periods.get(row.fiscalPeriodId);
      const figures = VatReturnFiguresSchema.parse(row.figures);
      const paidNpr = await this.paidNpr(tx, scope, 'vat', row.fiscalPeriodId);
      const tieOut =
        withTieOut && period !== undefined ? await this.ledgerVat(tx, scope, period) : null;
      out.push({
        id: row.id,
        kind: row.kind,
        fiscalPeriodId: row.fiscalPeriodId,
        revision: row.revision,
        status: row.status,
        figures,
        preparedBy: row.preparedBy ?? null,
        preparedAt: row.preparedAt?.toISOString() ?? null,
        filedOn: row.filedOn ?? null,
        filedBy: row.filedBy ?? null,
        filingReference: row.filingReference ?? null,
        proofDocumentId: row.proofDocumentId ?? null,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        periodName: period?.name ?? '',
        isExample: example !== undefined,
        paidNpr,
        filingEnabled,
        tieOut,
      });
    }
    return out;
  }
}
