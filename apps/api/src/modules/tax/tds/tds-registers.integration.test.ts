// Integration tests of the TDS registers (P7 unit F20) on a real database: the deducted register totals to the bills'
// TDS (approved and onward, this entity, the range; credit notes negative), the withheld register to the verified
// receipts' TDS, an export writes one audit row, and `reviewed` follows the example codes. Needs Docker.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { RoleKey } from '@bos/contracts';
import { bsPeriodsOf } from '@bos/locale';
import {
  createCompanyBankAccount,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { TdsRegistersService } from './tds-registers.service';

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let current: TxScope;
let audit: AuditService;
let service: TdsRegistersService;
const U = { proc: '', mgmt: '', finance: '' };
const accountIds = new Map<string, string>();
let vatCodeId: string;
let TDS_SERVICE: string;
let TDS_GOODS: string;

const NOVEMBER = { from: '2026-11-01', to: '2026-11-30' };

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), (tx) => tx.execute(q));
const idOf = (result: { rows: unknown[] }) => (result.rows[0] as { id: string }).id;

async function code(name: string, rateBp: number, isExample = false): Promise<string> {
  return idOf(
    await exec(
      scopeA,
      sql`INSERT INTO app.withholding_codes (tenant_id, code, name, applies_to, rate_bp, effective_from, is_example)
          VALUES (${scopeA.tenantId}, ${name}, ${name}, 'both', ${rateBp}, '2020-01-01', ${isExample})
          RETURNING id`,
    ),
  );
}

let panSeq = 0;
async function vendor(): Promise<string> {
  const { partyId } = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'vendor',
    organizationId: scopeA.organizationId,
  });
  await exec(
    scopeA,
    sql`UPDATE app.parties
        SET legal_name = ${`Vendor ${partyId.slice(0, 6)}`},
            pan_vat_no = ${String(300_000_000 + (panSeq += 1))}
        WHERE id = ${partyId} AND tenant_id = ${scopeA.tenantId}`,
  );
  await exec(
    scopeA,
    sql`INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
        VALUES (${partyId}, ${scopeA.tenantId}, 'approved', ${U.proc}, ${U.mgmt})`,
  );
  for (const s of [scopeA, scopeB]) {
    await exec(
      s,
      sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
          VALUES (${s.tenantId}, ${s.organizationId}, ${partyId}, true)`,
    );
  }
  return partyId;
}

async function doc(scope: TxScope, vendorId: string): Promise<string> {
  return idOf(
    await exec(
      scope,
      sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'vendor_bill_intake', ${vendorId}) RETURNING id`,
    ),
  );
}

const cents = (text: string) => Math.round(Number(text) * 100);
const money = (c: number) => (c / 100).toFixed(2);

let billSeq = 0;
interface BillLine {
  net: string;
  tds: string;
  codeId: string;
}
async function bill(input: {
  vendorId: string;
  status: string;
  invoiceDate: string;
  kind?: 'bill' | 'vendor_credit_note';
  scope?: TxScope;
  creditsBillId?: string;
  lines: BillLine[];
}): Promise<string> {
  const scope = input.scope ?? scopeA;
  const kind = input.kind ?? 'bill';
  const net = input.lines.reduce((total, l) => total + cents(l.net), 0);
  const vat = input.lines.reduce((total, l) => total + Math.round(cents(l.net) * 0.13), 0);
  const tds = input.lines.reduce((total, l) => total + cents(l.tds), 0);
  const payable = money(net + vat - tds);
  const firstCode = input.lines.find((l) => cents(l.tds) > 0)?.codeId ?? null;
  const documentId = await doc(scope, input.vendorId);
  const voided = input.status === 'voided';
  const billId = idOf(
    await exec(
      scope,
      sql`INSERT INTO app.vendor_bills (tenant_id, organization_id, kind, number, vendor_id, vendor_invoice_no,
            invoice_date, fiscal_year, currency, document_id, status, match_status, net_total, vat_total, tds_total,
            payable_total, withholding_code_id, fx_rate, payable_total_npr, entered_by, voided_by, voided_at,
            void_reason, credits_bill_id)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${kind}, ${`BILL-T-${(billSeq += 1)}`},
            ${input.vendorId}, ${`INV-${randomUUID().slice(0, 8)}`}, ${input.invoiceDate}, '2083/84', 'NPR',
            ${documentId}, ${input.status}, 'not_required', ${money(net)}, ${money(vat)}, ${money(tds)},
            ${payable}, ${firstCode}, '1', ${payable}, ${U.finance}, ${voided ? U.mgmt : null},
            ${voided ? sql`now()` : null}, ${voided ? 'Entered twice' : null}, ${input.creditsBillId ?? null})
          RETURNING id`,
    ),
  );
  let lineNo = 0;
  for (const line of input.lines) {
    const withholds = cents(line.tds) > 0;
    await exec(
      scope,
      sql`INSERT INTO app.vendor_bill_lines (tenant_id, organization_id, vendor_bill_id, line_no, description,
            account_id, quantity, unit_price, net_amount, tax_code_id, vat_amount, withholding_code_id, tds_amount)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${billId}, ${(lineNo += 1)}, 'Line', ${accountIds.get(scope.organizationId)!},
            '1', ${line.net}, ${line.net}, ${vatCodeId}, ${money(Math.round(cents(line.net) * 0.13))},
            ${withholds ? line.codeId : null}, ${line.tds})`,
    );
  }
  return billId;
}

let receiptSeq = 0;
async function receipt(input: {
  status: 'verified' | 'submitted' | 'reversed';
  receivedOn: string;
  amount: string;
  tds: string;
  codeId: string | null;
}): Promise<string> {
  const { partyId } = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'customer',
    organizationId: scopeA.organizationId,
  });
  await exec(
    scopeA,
    sql`UPDATE app.parties
        SET legal_name = ${`Customer ${partyId.slice(0, 6)}`},
            pan_vat_no = ${String(500_000_000 + (panSeq += 1))},
            address_line = 'Thamel 4', address_city = 'Kathmandu'
        WHERE id = ${partyId} AND tenant_id = ${scopeA.tenantId}`,
  );
  await exec(
    scopeA,
    sql`INSERT INTO app.customers (id, tenant_id)
        VALUES (${partyId}, ${scopeA.tenantId})`,
  );
  const numbered = input.status !== 'submitted';
  const seq = (receiptSeq += 1);
  return idOf(
    await exec(
      scopeA,
      sql`INSERT INTO app.payments (tenant_id, organization_id, customer_party_id, status, method, currency, amount,
            tds_withheld, withholding_code_id, received_on, fx_rate, amount_npr, tds_npr, submitted_by, channel,
            verified_by, verified_at, number, seq, fiscal_year)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${partyId}, ${input.status}, 'bank_transfer', 'NPR',
            ${input.amount}, ${input.tds}, ${input.codeId}, ${input.receivedOn},
            ${numbered ? '1' : null}, ${numbered ? input.amount : null}, ${numbered ? input.tds : null},
            ${U.finance}, 'staff', ${numbered ? U.mgmt : null}, ${numbered ? sql`now()` : null},
            ${numbered ? `RCPT-T-${String(seq).padStart(5, '0')}` : null}, ${numbered ? seq : null},
            ${numbered ? '2083/84' : null})
          RETURNING id`,
    ),
  );
}

async function exportEvents(entityId: string): Promise<number> {
  const events = await audit.list(scopeA, { entityId, limit: 20 });
  return events.filter((event) => event.action === 'tax.tds_register.exported').length;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const otherEntityId = randomUUID();
  await exec(
    scopeA,
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${otherEntityId}, ${scopeA.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
  );
  scopeB = { tenantId: scopeA.tenantId, organizationId: otherEntityId };
  current = scopeA;

  const staff = async (roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId, roleKeys: [roleKey] }))
      .userId;
  U.proc = await staff('procurement');
  U.mgmt = await staff('management');
  U.finance = await staff('finance');

  accountIds.set(scopeA.organizationId, (await createExpenseAccount(appPool, scopeA)).id);
  accountIds.set(scopeB.organizationId, (await createExpenseAccount(appPool, scopeB)).id);
  vatCodeId = idOf(
    await exec(
      scopeA,
      sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
          VALUES (${scopeA.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01') RETURNING id`,
    ),
  );
  TDS_SERVICE = await code('TDS_SERVICE', 150);
  TDS_GOODS = await code('TDS_GOODS', 100);

  audit = new AuditService(db);
  service = new TdsRegistersService(
    db,
    {
      current: () => ({
        scope: current,
        actor: systemActor('test'),
        principal: { orgKind: 'staff', status: 'active' } as Principal,
      }),
    },
    audit,
  );
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('the deducted register', () => {
  let vendorPan: string;

  it("totals the deducted register to the bills' TDS", async () => {
    const vendorA = await vendor();
    const vendorB = await vendor();
    await bill({
      vendorId: vendorA,
      status: 'approved',
      invoiceDate: '2026-11-09',
      lines: [
        { net: '10000.00', tds: '150.00', codeId: TDS_SERVICE },
        { net: '5000.00', tds: '50.00', codeId: TDS_GOODS },
      ],
    });
    await bill({
      vendorId: vendorB,
      status: 'paid',
      invoiceDate: '2026-11-10',
      lines: [{ net: '2000.00', tds: '30.00', codeId: TDS_SERVICE }],
    });
    const dto = await service.register('deducted', NOVEMBER);
    expect(dto.rows).toHaveLength(3);
    expect(dto.totalTdsNpr).toBe('230.00');
    expect(dto.totalBaseNpr).toBe('17000.00');
    const { rows } = await exec(
      scopeA,
      sql`SELECT sum(tds_total)::text AS total FROM app.vendor_bills
          WHERE tenant_id = ${scopeA.tenantId} AND status IN ('approved', 'paid')`,
    );
    expect((rows[0] as { total: string }).total).toBe(dto.totalTdsNpr);
    const { rows: pans } = await exec(
      scopeA,
      sql`SELECT pan_vat_no AS pan FROM app.parties WHERE id = ${vendorA}`,
    );
    vendorPan = (pans[0] as { pan: string }).pan;
    expect(dto.rows[0]).toMatchObject({
      ratePercent: '1.5',
      withholdingCode: 'TDS_SERVICE',
      pan: vendorPan,
      paidNpr: '0.00',
      sourceType: 'vendor_bill',
    });
  });

  it('leaves out draft, voided and out-of-range bills and other entities', async () => {
    const vendorC = await vendor();
    const line = [{ net: '1000.00', tds: '15.00', codeId: TDS_SERVICE }];
    await bill({ vendorId: vendorC, status: 'voided', invoiceDate: '2026-11-11', lines: line });
    await bill({
      vendorId: vendorC,
      status: 'pending_approval',
      invoiceDate: '2026-11-11',
      lines: line,
    });
    await bill({ vendorId: vendorC, status: 'approved', invoiceDate: '2026-12-01', lines: line });
    await bill({
      vendorId: vendorC,
      status: 'approved',
      invoiceDate: '2026-11-11',
      scope: scopeB,
      lines: line,
    });
    const dto = await service.register('deducted', NOVEMBER);
    expect(dto.rows).toHaveLength(3);
    expect(dto.totalTdsNpr).toBe('230.00');
    expect(dto.totalBaseNpr).toBe('17000.00');
  });

  it('counts a vendor credit note negative', async () => {
    const vendorD = await vendor();
    const originalBillId = await bill({
      vendorId: vendorD,
      status: 'approved',
      invoiceDate: '2026-11-20',
      lines: [{ net: '2000.00', tds: '30.00', codeId: TDS_SERVICE }],
    });
    const creditId = await bill({
      vendorId: vendorD,
      status: 'approved',
      invoiceDate: '2026-11-21',
      kind: 'vendor_credit_note',
      creditsBillId: originalBillId,
      lines: [{ net: '1000.00', tds: '15.00', codeId: TDS_SERVICE }],
    });
    const dto = await service.register('deducted', { from: '2026-11-20', to: '2026-11-21' });
    expect(dto.rows.find((row) => row.sourceId === creditId)?.tdsNpr).toBe('-15.00');
    expect(dto.totalTdsNpr).toBe('15.00');
  });
});

describe('the withheld register', () => {
  it("totals the withheld register to the receipts' TDS", async () => {
    const window = { from: '2026-11-01', to: '2026-11-15' };
    await receipt({
      status: 'verified',
      receivedOn: '2026-11-09',
      amount: '9850.00',
      tds: '150.00',
      codeId: TDS_SERVICE,
    });
    const noCode = await receipt({
      status: 'verified',
      receivedOn: '2026-11-12',
      amount: '990.00',
      tds: '10.00',
      codeId: null,
    });
    await receipt({
      status: 'submitted',
      receivedOn: '2026-11-10',
      amount: '980.00',
      tds: '20.00',
      codeId: TDS_SERVICE,
    });
    await receipt({
      status: 'reversed',
      receivedOn: '2026-11-10',
      amount: '970.00',
      tds: '30.00',
      codeId: TDS_SERVICE,
    });
    await receipt({
      status: 'verified',
      receivedOn: '2026-11-11',
      amount: '500.00',
      tds: '0',
      codeId: null,
    });
    const dto = await service.register('withheld', window);
    expect(dto.rows).toHaveLength(2);
    expect(dto.totalTdsNpr).toBe('160.00');
    expect(dto.totalBaseNpr).toBe('11000.00');
    expect(dto.rows.find((row) => row.sourceId === noCode)).toMatchObject({
      withholdingCode: '',
      ratePercent: '',
      sourceType: 'payment',
    });
  });
});

describe('export and review', () => {
  it('writes an audit row only for an export', async () => {
    const entityId = 'deducted:2026-11-01:2026-11-30';
    const before = await exportEvents(entityId);
    await service.register('deducted', NOVEMBER);
    expect(await exportEvents(entityId)).toBe(before);
    await service.export('deducted', NOVEMBER);
    expect(await exportEvents(entityId)).toBe(before + 1);
  });

  // Runs last in the file: it clears the example flag of every code of the tenant.
  it('reports reviewed false while a code is an example', async () => {
    await code('T6-ZERO', 0, true);
    expect((await service.register('deducted', NOVEMBER)).reviewed).toBe(false);
    await exec(
      scopeA,
      sql`UPDATE app.withholding_codes SET is_example = false WHERE tenant_id = ${scopeA.tenantId}`,
    );
    expect((await service.register('deducted', NOVEMBER)).reviewed).toBe(true);
  });
});

function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + n));
  return dt.toISOString().slice(0, 10);
}

describe('deposited', () => {
  const BS = bsPeriodsOf('2083/84');
  let periods: { id: string; name: string; startDate: string; endDate: string }[] = [];
  let bankAccountId = '';

  async function seedPeriods() {
    if (periods.length > 0) return;
    const yearId = idOf(
      await exec(
        scopeA,
        sql`INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, '2083/84', ${BS[0]!.start}, ${BS[11]!.end})
            RETURNING id`,
      ),
    );
    periods = [];
    for (const p of BS) {
      const id = idOf(
        await exec(
          scopeA,
          sql`INSERT INTO app.fiscal_periods (tenant_id, organization_id, fiscal_year_id, period_no, bs_year,
                bs_month, name, start_date, end_date)
              VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${yearId}, ${p.periodNo}, ${p.bsYear},
                ${p.bsMonth}, ${p.name}, ${p.start}, ${p.end}) RETURNING id`,
        ),
      );
      periods.push({ id, name: p.name, startDate: p.start, endDate: p.end });
    }
    bankAccountId = (
      await createCompanyBankAccount(appPool, {
        ...scopeA,
        name: 'Operating',
      })
    ).id;
  }

  function periodByName(name: string) {
    const hit = periods.find((p) => p.name === name);
    if (hit === undefined) throw new Error(`no period ${name}`);
    return hit;
  }

  async function tdsPayment(
    period: { id: string; startDate: string },
    amount: string,
    status: 'recorded' | 'confirmed',
    number: string,
  ) {
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      const payout = await tx.execute<{ id: string }>(
        sql`INSERT INTO app.payouts (tenant_id, organization_id, number, seq, fiscal_year, payee_kind,
              direction, method, from_bank_account_id, currency, amount, paid_on, status, recorded_by,
              fx_rate, amount_npr)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, null, null, null, 'tax_authority',
              'pay', 'bank_transfer', ${bankAccountId}, 'NPR', ${amount}, ${addDays(period.startDate, 8)},
              'recorded', ${U.finance}, null, null) RETURNING id`,
      );
      const payoutId = payout.rows[0]!.id;
      const tp = await tx.execute<{ id: string }>(
        sql`INSERT INTO app.tax_payments (tenant_id, organization_id, kind, fiscal_period_id, amount, payout_id,
              created_by)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'tds', ${period.id}, ${amount}, ${payoutId},
              ${U.finance}) RETURNING id`,
      );
      const tpId = tp.rows[0]!.id;
      await tx.execute(
        sql`INSERT INTO app.payout_lines (tenant_id, organization_id, payout_id, line_no, source_kind,
              tax_payment_id, amount)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${payoutId}, 1, 'tax_liability', ${tpId},
              ${amount})`,
      );
      if (status === 'confirmed') {
        await tx.execute(
          sql`UPDATE app.payouts SET status = 'confirmed', number = ${number},
                seq = ${Number(number.split('-')[2])}, fiscal_year = '2083/84',
                confirmed_by = ${U.mgmt}, confirmed_at = now(), fx_rate = 1, amount_npr = ${amount}
              WHERE id = ${payoutId}::uuid`,
        );
      }
    });
  }

  it('T1 confirmed TDS payments fill Deposited first in, first out', async () => {
    await seedPeriods();
    const period = periodByName('Magh 2083');
    const vendorA = await vendor();
    const vendorB = await vendor();
    const billA = await bill({
      vendorId: vendorA,
      status: 'approved',
      invoiceDate: addDays(period.startDate, 2),
      lines: [{ net: '10000.00', tds: '150.00', codeId: TDS_SERVICE }],
    });
    const billB = await bill({
      vendorId: vendorB,
      status: 'approved',
      invoiceDate: addDays(period.startDate, 4),
      lines: [{ net: '10000.00', tds: '100.00', codeId: TDS_SERVICE }],
    });
    await tdsPayment(period, '200.00', 'confirmed', 'PV-2083-00001');
    await tdsPayment(period, '50.00', 'recorded', 'PV-2083-00002');
    current = scopeA;
    const dto = await service.register('deducted', {
      from: period.startDate,
      to: period.endDate,
    });
    expect(dto.rows.find((r) => r.sourceId === billA)?.paidNpr).toBe('150.00');
    expect(dto.rows.find((r) => r.sourceId === billB)?.paidNpr).toBe('50.00');
    const filtered = await service.register('deducted', {
      from: period.startDate,
      to: period.endDate,
      partyId: vendorB,
    });
    expect(filtered.rows).toHaveLength(1);
    expect(filtered.rows[0]?.paidNpr).toBe('50.00');
  });

  it('T2 the deducted register selects by tax period', async () => {
    await seedPeriods();
    const period = periodByName('Falgun 2083');
    const prev = periodByName('Magh 2083');
    const vendorC = await vendor();
    const billId = await bill({
      vendorId: vendorC,
      status: 'approved',
      invoiceDate: addDays(prev.startDate, 10),
      lines: [{ net: '2000.00', tds: '30.00', codeId: TDS_SERVICE }],
    });
    await exec(
      scopeA,
      sql`UPDATE app.vendor_bills SET tax_period_date = ${period.startDate}::date WHERE id = ${billId}::uuid`,
    );
    current = scopeA;
    const inM = await service.register('deducted', {
      from: period.startDate,
      to: period.endDate,
    });
    const row = inM.rows.find((r) => r.sourceId === billId);
    expect(row).toBeDefined();
    expect(row?.date).toBe(addDays(prev.startDate, 10));
    const inPrev = await service.register('deducted', {
      from: prev.startDate,
      to: prev.endDate,
    });
    expect(inPrev.rows.find((r) => r.sourceId === billId)).toBeUndefined();
  });
});
