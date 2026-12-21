// Real: isolated migrated Postgres, bos_app tenant policies, ledger items, service, controller and audit.
// Faked: request caller and clock. Historical allocation timestamps are explicit fixture inputs.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payouts/aging.integration.test.ts
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  PayablesAgingDtoSchema,
  PayablesDueRowDtoSchema,
  VendorStatementDtoSchema,
  type Currency,
} from '@bos/contracts';
import {
  createCompanyBankAccount,
  createCostCenter,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  openItemAllocations,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Global, HttpException, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Dec, moneyToString } from '@bos/money-rules';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../platform/authz/decorators';
import type { Principal } from '../../platform/authz/principal';
import { crossTenantBuilders } from '../../testing/cross-tenant/payables-aging.cross-tenant';
import { DB, type Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { LedgerService } from '../ledger/ledger.service';
import { ReportsCaller } from '../reports/reports.caller';
import { ReportsModule } from '../reports/reports.module';
import { ReportsService } from '../reports/reports.service';
import { PayablesAgingCaller } from './aging.caller';
import { PayablesAgingController } from './aging.controller';
import { PayablesAgingModule } from './aging.module';
import { PayablesAgingService } from './aging.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });
let testDb: TestDatabase, appPool: Pool, ownerPool: Pool, db: Db;
let scope: TxScope, scopeB: TxScope, user: string, checker: string, department: string;
let grants: Principal['grants'];
let service: PayablesAgingService;
const actor = systemActor('test');
const ledger = new LedgerService();
const caller = {
  current: () => ({
    scope,
    actor,
    principal: {
      ...scope,
      userId: user,
      zitadelUserId: 'test-user',
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active',
      grants,
    } satisfies Principal,
  }),
};
const exec = (statement: SQL, s = scope) =>
  withTx(db, s, actor, async (tx) => await tx.execute(statement));
const due = (q = {}) => service.due({ limit: 25, offset: 0, ...q });
const statement = (id: string, q: unknown = { from: '2026-11-01', to: '2026-12-05' }) =>
  service.vendorStatement(id, q);
async function failure(work: Promise<unknown>) {
  try {
    await work;
  } catch (e) {
    if (e instanceof HttpException) return { status: e.getStatus(), body: e.getResponse() };
    throw e;
  }
  throw new Error('expected refusal');
}
beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
});
afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});
beforeEach(async () => {
  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  scopeB = { tenantId: scope.tenantId, organizationId: randomUUID() };
  await exec(
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default) VALUES (${scopeB.organizationId}, ${scope.tenantId}, ${scopeB.organizationId}, 'Other', ${randomUUID()}, 'Other', false)`,
  );
  user = (await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId })).userId;
  checker = (await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId })).userId;
  department = (await createDepartment(appPool, scope)).departmentId;
  grants = new Map([['ap.read', 'all']]);
  service = new PayablesAgingService(
    db,
    new AuditService(db),
    caller,
    () => new Date('2026-12-05T06:00:00Z'),
  );
});
let sequence = 0;
async function vendor(name = 'Vendor', s = scope) {
  const { partyId: id } = await createParty(appPool, { ...s, kind: 'vendor' });
  const pan = String(600_000_000 + ++sequence);
  await exec(
    sql`UPDATE app.parties SET legal_name = ${name}, pan_vat_no = ${pan}
        WHERE tenant_id = ${s.tenantId} AND id = ${id}`,
    s,
  );
  await exec(
    sql`INSERT INTO app.vendors (id,tenant_id,status,created_by,approved_by) VALUES (${id},${s.tenantId},'approved',${user},${checker})`,
    s,
  );
  await exec(
    sql`INSERT INTO app.vendor_accounts (tenant_id,organization_id,vendor_id,active) VALUES (${s.tenantId},${s.organizationId},${id},true)`,
    s,
  );
  return id;
}
async function document(id: string, s = scope) {
  const { rows } = await exec(
    sql`INSERT INTO app.documents (tenant_id,organization_id,owner_type,owner_id) VALUES (${s.tenantId},${s.organizationId},'vendor_bill',${id}) RETURNING id`,
    s,
  );
  return (rows[0] as { id: string }).id;
}
async function bank(id: string) {
  const evidence = await document(id);
  const bankId = randomUUID();
  await exec(
    sql`INSERT INTO app.vendor_bank_accounts (id,tenant_id,vendor_id,bank_name,account_name,account_number_enc,account_fingerprint,last4,status,proposed_by,proposed_via,verified_by,callback_evidence_document_id) VALUES (${bankId},${scope.tenantId},${id},'Test Bank','Vendor',decode('00','hex'),${randomUUID()},'4321','active',${user},'staff',${checker},${evidence})`,
  );
  return bankId;
}
async function bill(
  id: string,
  opts: {
    amount?: string;
    currency?: Currency;
    invoiceDate?: string;
    dueDate?: string;
    status?: string;
    purchaseOrderId?: string;
    scope?: TxScope;
  } = {},
) {
  const s = opts.scope ?? scope,
    billId = randomUUID(),
    amount = opts.amount ?? '1000.00',
    currency = opts.currency ?? 'NPR';
  const fx = currency === 'INR' ? '1.6' : '1',
    amountNpr = moneyToString(new Dec(amount).times(fx));
  const date = opts.invoiceDate ?? '2026-11-01',
    dueDate = opts.dueDate ?? '2026-11-20',
    number = `BILL-${randomUUID()}`;
  const doc = await document(billId, s);
  await exec(
    sql`INSERT INTO app.vendor_bills (id,tenant_id,organization_id,number,vendor_id,vendor_invoice_no,invoice_date,due_date,fiscal_year,currency,document_id,status,net_total,payable_total,fx_rate,fx_source,fx_date,payable_total_npr,entered_by,purchase_order_id) VALUES (${billId},${s.tenantId},${s.organizationId},${number},${id},${randomUUID()},${date},${dueDate},'2083/84',${currency},${doc},${opts.status ?? 'approved'},${amount},${amount},${fx},${currency === 'NPR' ? null : 'manual'},${currency === 'NPR' ? null : date},${amountNpr},${user},${opts.purchaseOrderId ?? null})`,
    s,
  );
  const item = await withTx(
    db,
    s,
    actor,
    async (tx) =>
      await ledger.openItem(tx, s, actor, {
        side: 'payable',
        direction: 'credit',
        partyId: id,
        sourceType: 'vendor_bill',
        sourceId: billId,
        currency,
        amount,
        amountNpr,
        fxRate: fx,
        fxSource: currency === 'NPR' ? null : 'manual',
        fxDate: currency === 'NPR' ? null : date,
        documentDate: date,
        accountingDate: date,
        dueDate,
      }),
  );
  return { billId, itemId: item.item.id, number };
}
async function payment(
  id: string,
  creditItemId: string | null,
  amount = '400.00',
  date = '2026-11-05',
  currency: Currency = 'NPR',
  allocatedAt?: string,
) {
  const fx = currency === 'INR' ? '1.6' : '1';
  return withTx(db, scope, actor, async (tx) => {
    const { item } = await ledger.openItem(tx, scope, actor, {
      side: 'payable',
      direction: 'debit',
      partyId: id,
      sourceType: 'vendor_payment',
      sourceId: randomUUID(),
      currency,
      amount,
      amountNpr: moneyToString(new Dec(amount).times(fx)),
      fxRate: fx,
      fxSource: currency === 'NPR' ? null : 'manual',
      fxDate: date,
      documentDate: date,
      accountingDate: date,
    });
    if (creditItemId)
      await tx.insert(openItemAllocations).values({
        ...scope,
        debitItemId: item.id,
        creditItemId,
        amount,
        createdAt: new Date(allocatedAt ?? `${date}T06:00:00Z`),
      });
    return item.id;
  });
}
async function projectChain(id: string) {
  const projectId = randomUUID(),
    pr = randomUUID(),
    po = randomUUID();
  const cc = (await createCostCenter(appPool, scope)).costCenterId;
  await exec(
    sql`INSERT INTO app.projects (id,tenant_id,organization_id,code,name,origin,type,project_manager_user_id,manual_reason) VALUES (${projectId},${scope.tenantId},${scope.organizationId},${`PRJ-${randomUUID()}`},'Aging project','manual','software',${user},'Fixture')`,
  );
  await exec(
    sql`INSERT INTO app.purchase_requests (id,tenant_id,organization_id,request_type,department_id,requester_user_id,cost_center_id,justification,required_by,budget_code,currency,project_id) VALUES (${pr},${scope.tenantId},${scope.organizationId},'goods',${department},${user},${cc},'Test','2026-12-01','IT','NPR',${projectId})`,
  );
  await exec(
    sql`INSERT INTO app.purchase_orders (id,tenant_id,organization_id,number,number_seq,fiscal_year,purchase_request_id,vendor_id,currency,payment_terms_days,approved_total,fx_rate,approved_total_npr,approved_band,created_by) VALUES (${po},${scope.tenantId},${scope.organizationId},${`PO-${randomUUID()}`},${++sequence},'2083/84',${pr},${id},'NPR',30,'1000.00',1,'1000.00','base',${user})`,
  );
  return { projectId, po };
}
async function request(id: string, openItemId: string, amount = '300.00') {
  const bankId = await bank(id);
  const company = await createCompanyBankAccount(appPool, scope);
  const rid = randomUUID(),
    lineId = randomUUID();
  await exec(
    sql`INSERT INTO app.payment_requests (id,tenant_id,organization_id,vendor_id,payment_type,currency,total_amount,from_bank_account_id,vendor_bank_account_id,bank_last4,status,requested_by) VALUES (${rid},${scope.tenantId},${scope.organizationId},${id},'settlement','NPR',${amount},${company.id},${bankId},'4321','approved',${user})`,
  );
  await exec(
    sql`INSERT INTO app.payment_request_lines (id,tenant_id,organization_id,payment_request_id,line_no,open_item_id,amount) VALUES (${lineId},${scope.tenantId},${scope.organizationId},${rid},1,${openItemId},${amount})`,
  );
  return { rid, lineId };
}

describe('aging', () => {
  it('I1 aging needs no data to answer', async () => {
    const r = PayablesAgingDtoSchema.parse(await service.aging({}));
    expect(r.rows).toEqual([]);
    expect(Object.values(r.totalsNpr)).toEqual(Array(6).fill('0.00'));
    expect(r.asOf).toBe('2026-12-05');
  });
  it('I2 aging lists only approved payable bills of the acting entity', async () => {
    const a = await vendor('Here'),
      b = await vendor('Elsewhere', scopeB);
    await bill(a);
    await bill(b, { scope: scopeB });
    expect((await service.aging({})).rows.map((r) => r.vendor.id)).toEqual([a]);
  });
  it('I3 aging reconciles to bills less payments', async () => {
    const v = await vendor(),
      b = await bill(v);
    await payment(v, b.itemId);
    expect((await service.aging({})).rows[0]).toMatchObject({
      buckets: { d1_15: '600.00' },
      totalOpen: '600.00',
    });
  });
  it('I4 the aging total equals the open payable items per currency', async () => {
    const v = await vendor();
    for (const currency of ['NPR', 'NPR', 'NPR', 'INR', 'INR'] as const) {
      const b = await bill(v, { currency });
      await payment(v, b.itemId, '33.33', '2026-11-05', currency);
    }
    const r = await service.aging({});
    const expected = await ownerPool.query<{ currency: Currency; amount: string }>(
      "SELECT currency,sum(open_amount)::numeric(18,2)::text AS amount FROM app.open_item_balances WHERE tenant_id=$1 AND organization_id=$2 AND side='payable' AND direction='credit' GROUP BY currency",
      [scope.tenantId, scope.organizationId],
    );
    expect(r.rows.map((x) => [x.currency, x.totalOpen]).sort()).toEqual(
      expected.rows.map((x) => [x.currency, x.amount]).sort(),
    );
  });
  it('I5 an earlier as-of date ignores later payments and later bills', async () => {
    const v = await vendor(),
      b = await bill(v);
    await payment(v, b.itemId, '400.00', '2026-12-05');
    await bill(v, { invoiceDate: '2026-12-05', dueDate: '2026-12-05' });
    expect((await service.aging({ asOf: '2026-12-04' })).rows[0]!.totalOpen).toBe('1000.00');
  });
  it('as-of allocations stop exactly at Kathmandu midnight', async () => {
    const v = await vendor(),
      b = await bill(v);
    await payment(v, b.itemId, '100.00', '2026-12-04', 'NPR', '2026-12-04T18:14:59.999Z');
    await payment(v, b.itemId, '100.00', '2026-12-04', 'NPR', '2026-12-04T18:15:00.000Z');
    expect((await service.aging({ asOf: '2026-12-04' })).rows[0]!.totalOpen).toBe('900.00');
    expect((await service.aging({ asOf: '2026-12-05' })).rows[0]!.totalOpen).toBe('800.00');
  });
  it('signed allocation reversals restore the historical bill balance on their own day', async () => {
    const v = await vendor(),
      b = await bill(v),
      debit = await payment(v, b.itemId, '400.00', '2026-12-04');
    const { rows } = await ownerPool.query<{ id: string }>(
      'SELECT id FROM app.open_item_allocations WHERE tenant_id=$1 AND debit_item_id=$2',
      [scope.tenantId, debit],
    );
    await withTx(db, scope, actor, async (tx) => {
      await tx.insert(openItemAllocations).values({
        ...scope,
        debitItemId: debit,
        creditItemId: b.itemId,
        amount: '-400.00',
        reversesAllocationId: rows[0]!.id,
        reason: 'Test reversal',
        createdAt: new Date('2026-12-05T06:00:00Z'),
      });
    });
    expect((await service.aging({ asOf: '2026-12-04' })).rows[0]!.totalOpen).toBe('600.00');
    expect((await service.aging({ asOf: '2026-12-05' })).rows[0]!.totalOpen).toBe('1000.00');
  });
  it('I6 an as-of date after today is refused', async () => {
    expect(await failure(service.aging({ asOf: '2026-12-06' }))).toMatchObject({
      status: 400,
      body: { message: 'The aging date cannot be after today' },
    });
  });
  it('I7 vendor, currency and project filters narrow the rows', async () => {
    const v = await vendor(),
      other = await vendor(),
      p = await projectChain(v);
    await bill(v, { purchaseOrderId: p.po });
    await bill(v, { currency: 'INR' });
    await bill(other);
    expect((await service.aging({ vendorId: v })).rows).toHaveLength(2);
    expect((await service.aging({ currency: 'INR' })).rows.map((r) => r.currency)).toEqual(['INR']);
    expect((await service.aging({ projectId: p.projectId })).rows).toHaveLength(1);
  });
  it('I8 export writes one audit row', async () => {
    await service.aging({});
    await service.aging({ export: '1' });
    const { rows } = await ownerPool.query(
      'SELECT entity_type,entity_id,meta FROM audit.audit_events WHERE tenant_id=$1 AND action=$2',
      [scope.tenantId, 'payables.aging.exported'],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entity_type: 'open_items', entity_id: scope.organizationId });
  });
});
describe('due', () => {
  it('I9 the due list filters by due dates', async () => {
    const v = await vendor();
    for (const dueDate of ['2026-11-01', '2026-12-01', '2026-12-20']) await bill(v, { dueDate });
    const r = await due({ dueFrom: '2026-11-15', dueTo: '2026-12-15' });
    expect(r.total).toBe(1);
    expect(r.rows[0]!.dueDate).toBe('2026-12-01');
  });
  it('I10 the due list filters by currency', async () => {
    const v = await vendor();
    await bill(v);
    await bill(v, { currency: 'INR' });
    expect((await due({ currency: 'INR' })).rows.map((r) => r.currency)).toEqual(['INR']);
  });
  it('I11 the due list filters by vendor', async () => {
    const v = await vendor(),
      o = await vendor();
    await bill(v);
    await bill(o);
    expect((await due({ vendorId: v })).rows.map((r) => r.vendor.id)).toEqual([v]);
  });
  it('I12 the due list filters by project', async () => {
    const v = await vendor(),
      p = await projectChain(v);
    await bill(v, { purchaseOrderId: p.po });
    await bill(v);
    expect((await due({ projectId: p.projectId })).rows.map((r) => r.projectId)).toEqual([
      p.projectId,
    ]);
  });
  it('I13 requested is the unpaid part of claiming requests', async () => {
    const v = await vendor(),
      b = await bill(v);
    await request(v, b.itemId);
    expect(PayablesDueRowDtoSchema.parse((await due()).rows[0])).toMatchObject({
      outstanding: '1000.00',
      requested: '300.00',
      payable: '700.00',
    });
  });
  it('confirmed payouts reduce a partial request claim; recorded and reversed payouts do not', async () => {
    const v = await vendor(),
      b = await bill(v),
      req = await request(v, b.itemId);
    await exec(sql`UPDATE app.payment_requests SET status='partially_paid' WHERE id=${req.rid}`);
    let confirmed = '';
    for (const status of ['confirmed', 'recorded'] as const) {
      const id = randomUUID();
      if (status === 'confirmed') confirmed = id;
      await withTx(db, scope, actor, async (tx) => {
        await tx.execute(
          sql`INSERT INTO app.payouts (id,tenant_id,organization_id,number,seq,fiscal_year,payee_kind,vendor_id,payment_request_id,method,from_bank_account_id,payee_bank_last4,currency,amount,paid_on,status,recorded_by,confirmed_by,confirmed_at,fx_rate,amount_npr) SELECT ${id},tenant_id,organization_id,NULL,NULL,NULL,'vendor',vendor_id,id,'bank_transfer',from_bank_account_id,'4321','NPR','100.00','2026-11-05','recorded',${user},NULL,NULL,1,'100.00' FROM app.payment_requests WHERE id=${req.rid} AND tenant_id=${scope.tenantId} AND organization_id=${scope.organizationId}`,
        );
        await tx.execute(
          sql`INSERT INTO app.payout_lines (tenant_id,organization_id,payout_id,line_no,source_kind,payment_request_line_id,open_item_id,amount) VALUES (${scope.tenantId},${scope.organizationId},${id},1,'payment_request_line',${req.lineId},${b.itemId},'100.00')`,
        );
        if (status === 'confirmed')
          await tx.execute(
            sql`UPDATE app.payouts SET status='confirmed',number=${`PV-${id}`},seq=1,fiscal_year='2083/84',confirmed_by=${checker},confirmed_at='2026-11-05T06:00:00Z' WHERE id=${id}`,
          );
      });
    }
    await payment(v, b.itemId, '100.00');
    expect((await due()).rows[0]).toMatchObject({
      outstanding: '900.00',
      requested: '200.00',
      payable: '700.00',
    });
    await exec(
      sql`UPDATE app.payouts SET status='reversed',reversal_reason='Test reversal',reversed_by=${checker},reversed_at=now() WHERE id=${confirmed}`,
    );
    expect((await due()).rows[0]!.requested).toBe('300.00');
  });
  it('I14 the due list refuses a caller with neither permission and marks a vendor without a bank account on hold', async () => {
    const v = await vendor();
    await bill(v);
    grants = new Map([['ar.read', 'all']]);
    expect((await failure(due())).status).toBe(403);
    grants = new Map([
      ['payables.payment.request', 'all'],
      ['payables.bill.read', 'all'],
    ]);
    expect((await due()).rows[0]!.onHold).toBe(true);
  });
  it('active accounts remain requestable; inactive verified-bank accounts are held and missing entity accounts stay outside the list', async () => {
    const active = await vendor('Active'),
      inactive = await vendor('Inactive'),
      otherEntity = await vendor('Other entity', scopeB);
    await bank(active);
    await bank(inactive);
    await bank(otherEntity);
    await bill(active);
    await bill(inactive);
    await bill(otherEntity, { scope: scopeB });
    await exec(
      sql`UPDATE app.vendor_accounts SET active=false WHERE tenant_id=${scope.tenantId} AND organization_id=${scope.organizationId} AND vendor_id=${inactive}`,
    );
    const result = await due();
    expect(result.total).toBe(2);
    expect(result.rows.map((r) => [r.vendor.id, r.onHold])).toEqual([
      [active, false],
      [inactive, true],
    ]);
    const controller = new PayablesAgingController(service);
    const oldScope = scope;
    scope = scopeB;
    try {
      expect(
        (await controller.due({}, { setHeader: () => undefined } as never)).map((r) => r.vendor.id),
      ).toEqual([otherEntity]);
    } finally {
      scope = oldScope;
    }
  });
  it('a requester sees only bills within its bill-read scope', async () => {
    const v = await vendor();
    await bill(v);
    grants = new Map([
      ['payables.payment.request', 'all'],
      ['payables.bill.read', 'own'],
    ]);
    expect((await due()).rows).toHaveLength(1);
    user = checker;
    expect((await due()).rows).toEqual([]);
  });
  it('paging counts all matches and date ranges are validated', async () => {
    const v = await vendor();
    await bill(v);
    await bill(v);
    const r = await due({ limit: 1, offset: 1 });
    expect(r.total).toBe(2);
    expect(r.rows).toHaveLength(1);
    expect((await failure(due({ dueFrom: '2026-12-05', dueTo: '2026-12-01' }))).status).toBe(400);
  });
});
describe('vendorStatement', () => {
  async function data() {
    const v = await vendor(),
      b = await bill(v);
    await payment(v, b.itemId);
    await payment(v, null, '200.00', '2026-11-10');
    return v;
  }
  it('I15 the statement lists bills, payments and advances with balances', async () => {
    const [s] = await statement(await data());
    VendorStatementDtoSchema.parse(s);
    expect(s!.lines.map((x) => x.kind)).toEqual(['bill', 'payment', 'payment']);
    expect(s!.lines.map((x) => x.balance)).toEqual(['1000.00', '600.00', '400.00']);
    expect(s!.advanceBalance).toBe('200.00');
  });
  it('I16 the statement opening balance covers what came before from', async () => {
    const [s] = await statement(await data(), { from: '2026-11-06', to: '2026-12-05' });
    expect(s).toMatchObject({ opening: '600.00', closing: '400.00' });
    expect(s!.lines).toHaveLength(1);
  });
  it('I17 the statement answers one entry per currency', async () => {
    const v = await vendor();
    await bill(v);
    await bill(v, { currency: 'INR' });
    expect((await statement(v)).map((s) => s.currency)).toEqual(['NPR', 'INR']);
  });
  it('I18 the statement of an unknown vendor or one of another entity is 404', async () => {
    expect((await failure(statement(randomUUID()))).status).toBe(404);
    expect((await failure(statement(await vendor('Other', scopeB)))).status).toBe(404);
  });
  it('I19 a statement export writes one audit row', async () => {
    const v = await vendor();
    await statement(v);
    await statement(v, { from: '2026-11-01', to: '2026-12-05', export: '1' });
    const r = await ownerPool.query(
      'SELECT entity_id FROM audit.audit_events WHERE tenant_id=$1 AND action=$2',
      [scope.tenantId, 'payables.vendor_statement.exported'],
    );
    expect(r.rows).toEqual([{ entity_id: v }]);
  });
  it('I20 from after to is refused', async () => {
    expect(
      (await failure(statement(await vendor(), { from: '2026-12-05', to: '2026-12-01' }))).status,
    ).toBe(400);
  });
  it('a foreign malformed statement query is hidden before validation', async () => {
    expect((await failure(statement(await vendor('Other', scopeB), {}))).status).toBe(404);
    expect((await failure(statement(await vendor(), {}))).status).toBe(400);
  });
});
describe('module', () => {
  it('the statement cross-tenant builder supplies a valid own query and hides the same record from another tenant', async () => {
    const foreign = await createTenantWithEntity(appPool);
    const context = {
      ownerPool,
      tenantA: { ...scope, idpOrgId: 'unused' },
      tenantB: foreign,
      userA: user,
      portalA: { userId: '', partyId: '', idpOrgId: '' },
      portalB: { userId: '', partyId: '', idpOrgId: '' },
    };
    const builder = crossTenantBuilders[0]!;
    const first = await builder.build(context),
      second = await builder.build(context);
    expect(first.id).not.toBe(second.id);
    const query = builder.queries!['GET /v1/payables/vendors/:id/statement'];
    expect(await statement(first.id!, query)).toEqual([]);
    const ownScope = scope;
    scope = { tenantId: foreign.tenantId, organizationId: foreign.organizationId };
    try {
      expect((await failure(statement(first.id!, {}))).status).toBe(404);
    } finally {
      scope = ownScope;
    }
  });
  it('I21 the module registers the Finance group and the payables aging link', async () => {
    @Global()
    @Module({ providers: [{ provide: DB, useValue: db }], exports: [DB] })
    class TestDbModule {}
    const mod = await Test.createTestingModule({
      imports: [TestDbModule, ReportsModule, PayablesAgingModule],
    })
      .overrideProvider(ReportsCaller)
      .useValue(caller)
      .overrideProvider(PayablesAgingCaller)
      .useValue(caller)
      .compile();
    try {
      await mod.init();
      expect(mod.get(ReportsService).list()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: 'payables_aging',
            groupHeading: 'Finance',
            href: '/payables/aging',
          }),
        ]),
      );
    } finally {
      await mod.close();
    }
  });
  it('I22 each route carries one permission marker', () => {
    for (const name of ['report', 'due', 'statement'] as const) {
      const fn = PayablesAgingController.prototype[name];
      expect(Reflect.getMetadata(CAN_KEY, fn)).toBe(name === 'due' ? undefined : 'ap.read');
      expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, fn)).toBe(
        name === 'due' ? true : undefined,
      );
    }
  });
});
