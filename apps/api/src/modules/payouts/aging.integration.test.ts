// Integration tests of the payables aging (P7 unit F12, tests I1 to I22) on a real Postgres (Testcontainers, needs
// Docker). Real: migrations as bos_owner, queries as bos_app (the ledger triggers, the open-item view and the audit
// chain run), PayablesAgingService with AuditService and LedgerService. Faked: the request caller (a pinned principal).
// The clock is the real one: an allocation's `created_at` is the moment it is keyed in, so "today" must be a day the
// fixtures were created on, and every date below counts back from the Kathmandu today at run time.
// Fixtures: a vendor is a party with a `vendors` row and an active `vendor_accounts` row; a bill is a `vendor_bills`
// row plus its payable credit item opened through LedgerService.openItem, the call the posting unit makes; a payment
// or an advance is a payable debit item, allocated to the bill for a payment and left open for an advance.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payouts/aging.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { DEFAULT_ROLE_PERMISSIONS, type Permission, type RoleKey, type Scope } from '@bos/contracts';
import {
  createCompanyBankAccount,
  createCostCenter,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../platform/authz/decorators';
import type { Principal } from '../../platform/authz/principal';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { ReportsService } from '../reports/reports.service';
import { LedgerService } from '../ledger/ledger.service';
import { kathmanduDay } from '../receivables/receivables.rules';
import { PayablesAgingController } from './aging.controller';
import { PayablesAgingModule } from './aging.module';
import { PayablesAgingService } from './aging.service';

const ledger = new LedgerService();
/** The Kathmandu today of this run; all dates below count from it. */
const TODAY = kathmanduDay(new Date());
const DAY_MS = 86_400_000;
/** The ISO date `offset` days from today (negative is earlier). */
const day = (offset: number): string =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10);
const CLOCK = () => new Date();

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;

/** The acting tenant and entity. */
let A: { scope: TxScope; idpOrgId: string };
/** Entity B of tenant A: another entity, the same tenant. */
let scopeB: TxScope;
const U = { fin: '', acct: '', mgmt: '', proc: '' };

/** The principal of `role` in `scope`, as the caller hands it to the service. */
function principalFor(
  scope: TxScope,
  userId: string,
  role: RoleKey,
  grants: ReadonlyMap<Permission, Scope> = new Map(
    Object.entries(DEFAULT_ROLE_PERMISSIONS[role]),
  ) as Map<Permission, Scope>,
): Principal {
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [role],
    departmentId: null,
    status: 'active',
    grants,
  };
}

const actorOf = (userId: string): Actor => ({
  kind: 'user',
  id: userId,
  correlationId: 'test-corr',
});

/** A service whose caller is pinned to `principal`, so parallel calls never share a mutable caller. */
function serviceFor(principal: Principal, scope: TxScope = A.scope): PayablesAgingService {
  const caller = {
    current: () => ({ scope, actor: actorOf(principal.userId), principal }),
  };
  return new PayablesAgingService(db, new AuditService(db), caller as never, CLOCK);
}

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), async (tx) => await tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>, scope: TxScope = A.scope) =>
  withTx(db, scope, systemActor('test'), async (tx) => await fn(tx), READ_ONLY);

/** The status and body of the HttpException `promise` rejects with. */
async function errorOf(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException)
      return { status: error.getStatus(), body: error.getResponse() };
    throw error;
  }
  throw new Error('expected the call to fail');
}

let panSeq = 0;
/** A vendor of `name` with an active account in each of `accountIn`. Returns the vendor party id. */
async function vendor(name: string, accountIn: TxScope[] = [A.scope]): Promise<string> {
  const { partyId } = await createParty(appPool, {
    tenantId: A.scope.tenantId,
    kind: 'vendor',
    organizationId: A.scope.organizationId,
  });
  await exec(
    A.scope,
    sql`INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
        VALUES (${partyId}, ${A.scope.tenantId}, ${name},
                ${String(400_000_000 + (panSeq += 1))}, 'approved', ${U.proc}, ${U.mgmt})`,
  );
  for (const s of accountIn) {
    await exec(
      s,
      sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
          VALUES (${s.tenantId}, ${s.organizationId}, ${partyId}, true)`,
    );
  }
  return partyId;
}

/** The verified bank account a request snapshots: active needs a verifier and a call-back evidence document. */
async function bank(vendorId: string, currency = 'NPR'): Promise<string> {
  const documentId = randomUUID();
  await exec(
    A.scope,
    sql`INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${documentId}, ${A.scope.tenantId}, ${A.scope.organizationId}, 'vendor', ${vendorId})`,
  );
  const id = randomUUID();
  await exec(
    A.scope,
    sql`INSERT INTO app.vendor_bank_accounts (id, tenant_id, vendor_id, bank_name, account_name,
          account_number_enc, account_fingerprint, last4, currency, status, proposed_by, proposed_via,
          verified_by, callback_evidence_document_id)
        VALUES (${id}, ${A.scope.tenantId}, ${vendorId}, 'Nabil Bank', 'Vendor Pvt Ltd',
                decode('00', 'hex'), ${`fp-${randomUUID()}`}, '4321', ${currency}, 'active',
                ${U.proc}, 'staff', ${U.acct}, ${documentId})`,
  );
  return id;
}

interface BillOptions {
  amount: string;
  currency?: 'NPR' | 'INR';
  invoiceDate?: string;
  dueDate?: string | null;
  status?: string;
  kind?: string;
  purchaseOrderId?: string | null;
  scope?: TxScope;
}

interface Bill {
  billId: string;
  itemId: string;
  number: string;
}

let billSeq = 0;
const NPR_OF = (currency: string, amount: string) =>
  currency === 'NPR' ? amount : (Number(amount) * 1.6).toFixed(2);

/** A bill of `amount` with its payable credit item, opened as the posting unit opens it. */
async function bill(vendorId: string, opts: BillOptions): Promise<Bill> {
  const scope = opts.scope ?? A.scope;
  const currency = opts.currency ?? 'NPR';
  // Due on or after the invoice date (the table refuses the reverse); a bill due before the default invoice day is
  // invoiced that same day.
  const defaultInvoice = day(-30);
  const invoiceDate =
    opts.invoiceDate ??
    (opts.dueDate !== null && opts.dueDate !== undefined && opts.dueDate < defaultInvoice
      ? opts.dueDate
      : defaultInvoice);
  billSeq += 1;
  const billId = randomUUID();
  const number = `BILL-${billSeq}`;
  const documentId = randomUUID();
  await exec(
    scope,
    sql`INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${documentId}, ${scope.tenantId}, ${scope.organizationId}, 'vendor_bill', ${billId})`,
  );
  await exec(
    scope,
    sql`INSERT INTO app.vendor_bills (id, tenant_id, organization_id, kind, number, vendor_id,
          vendor_invoice_no, invoice_date, due_date, fiscal_year, currency, purchase_order_id, document_id,
          status, net_total, vat_total, payable_total, fx_rate, fx_source, fx_date, payable_total_npr,
          entered_by)
        VALUES (${billId}, ${scope.tenantId}, ${scope.organizationId}, ${opts.kind ?? 'bill'}, ${number},
                ${vendorId}, ${`INV-${billSeq}`}, ${invoiceDate}, ${opts.dueDate ?? null}, '2083/84',
                ${currency}, ${opts.purchaseOrderId ?? null}, ${documentId}, ${opts.status ?? 'approved'},
                 ${opts.amount}, '0', ${opts.amount}, ${currency === 'NPR' ? '1' : '1.6'},
                 ${currency === 'NPR' ? null : 'manual'}, ${currency === 'NPR' ? null : invoiceDate},
                 ${NPR_OF(currency, opts.amount)}, ${U.fin})`,
  );
  const itemId = await withTx(db, scope, systemActor('test'), async (tx) => {
    const { item } = await ledger.openItem(tx, scope, systemActor('test'), {
      side: 'payable',
      direction: 'credit',
      partyId: vendorId,
      sourceType: 'vendor_bill',
      sourceId: billId,
      currency,
      amount: opts.amount,
      amountNpr: NPR_OF(currency, opts.amount),
      fxRate: currency === 'NPR' ? '1' : '1.6',
      fxSource: currency === 'NPR' ? null : 'manual',
      fxDate: currency === 'NPR' ? null : invoiceDate,
      documentDate: invoiceDate,
      dueDate: opts.dueDate ?? null,
    });
    return item.id;
  });
  return { billId, itemId, number };
}

/** A payable debit item: the money the company paid (`allocatedTo` set) or an advance (`null`). */
async function payoutItem(
  vendorId: string,
  amount: string,
  paidOn: string,
  allocatedTo: string | null,
  currency: 'NPR' | 'INR' = 'NPR',
): Promise<string> {
  return withTx(db, A.scope, systemActor('test'), async (tx) => {
    const { item } = await ledger.openItem(tx, A.scope, systemActor('test'), {
      side: 'payable',
      direction: 'debit',
      partyId: vendorId,
      sourceType: 'vendor_payment',
      sourceId: randomUUID(),
      currency,
      amount,
      amountNpr: NPR_OF(currency, amount),
      fxRate: currency === 'NPR' ? '1' : '1.6',
      fxSource: currency === 'NPR' ? null : 'manual',
      fxDate: currency === 'NPR' ? null : paidOn,
      documentDate: paidOn,
    });
    if (allocatedTo !== null) {
      await ledger.allocate(tx, A.scope, systemActor('test'), {
        debitItemId: item.id,
        creditItemId: allocatedTo,
        amount,
      });
    }
    return item.id;
  });
}

let poSeq = 0;
/** A project and a purchase order of `vendorId` on it. Returns the id of each. */
async function projectWithPo(
  vendorId: string,
): Promise<{ projectId: string; purchaseOrderId: string }> {
  const projectId = randomUUID();
  await exec(
    A.scope,
    sql`INSERT INTO app.projects (id, tenant_id, organization_id, code, name, origin, type,
          project_manager_user_id, status, manual_reason)
        VALUES (${projectId}, ${A.scope.tenantId}, ${A.scope.organizationId}, ${`P-${projectId.slice(0, 6)}`},
                'Rollout', 'manual', 'service', ${U.fin}, 'draft', 'F12 fixture')`,
  );
  const prId = randomUUID();
  const departmentId = (await createDepartment(appPool, A.scope)).departmentId;
  const costCenterId = (await createCostCenter(appPool, A.scope)).costCenterId;
  await exec(
    A.scope,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
          requester_user_id, cost_center_id, justification, required_by, budget_code, project_id, currency)
        VALUES (${prId}, ${A.scope.tenantId}, ${A.scope.organizationId}, 'goods', ${departmentId},
                ${U.proc}, ${costCenterId}, 'Laptops', ${day(30)}, 'IT-2083', ${projectId}, 'NPR')`,
  );
  const purchaseOrderId = randomUUID();
  poSeq += 1;
  await exec(
    A.scope,
    sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
          purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
          approved_total_npr, approved_band, created_by)
        VALUES (${purchaseOrderId}, ${A.scope.tenantId}, ${A.scope.organizationId},
                ${`PO-${poSeq}`}, ${poSeq}, '2083/84', ${prId}, ${vendorId}, 'NPR', 30,
                '1000.00', 1, '1000.00', 'base', ${U.proc})`,
  );
  return { projectId, purchaseOrderId };
}

/** An approved payment request with one line on `itemId`, as the approval leaves it. */
async function requestFor(
  vendorId: string,
  vendorBankId: string,
  itemId: string,
  amount: string,
  status = 'approved',
): Promise<string> {
  const companyBank = (await createCompanyBankAccount(appPool, { ...A.scope, name: 'Operating' })).id;
  const requestId = randomUUID();
  await exec(
    A.scope,
    sql`INSERT INTO app.payment_requests (id, tenant_id, organization_id, vendor_id, payment_type, currency,
          total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by)
        VALUES (${requestId}, ${A.scope.tenantId}, ${A.scope.organizationId}, ${vendorId}, 'settlement', 'NPR',
                ${amount}, ${companyBank}, ${vendorBankId}, '4321', ${status}, ${U.fin})`,
  );
  await exec(
    A.scope,
    sql`INSERT INTO app.payment_request_lines (id, tenant_id, organization_id, payment_request_id, line_no,
          open_item_id, amount)
        VALUES (${randomUUID()}, ${A.scope.tenantId}, ${A.scope.organizationId}, ${requestId}, 1, ${itemId},
                ${amount})`,
  );
  return requestId;
}

const agingOf = (principal: Principal, query: Record<string, unknown> = {}) =>
  serviceFor(principal).aging({ ...query });
/** The due list with the page defaults a caller would send. */
const dueOf = (principal: Principal, query: Record<string, unknown> = {}) =>
  serviceFor(principal).due({ limit: 100, offset: 0, ...query });

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 10 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  A = {
    scope: { tenantId: tenant.tenantId, organizationId: tenant.organizationId },
    idpOrgId: tenant.idpOrgId,
  };
  const otherEntityId = randomUUID();
  await exec(
    A.scope,
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${otherEntityId}, ${A.scope.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
  );
  scopeB = { tenantId: A.scope.tenantId, organizationId: otherEntityId };
  U.fin = (
    await createStaffUser(appPool, { ...A.scope, idpOrgId: A.idpOrgId, roleKeys: ['finance'] })
  ).userId;
  U.acct = (
    await createStaffUser(appPool, { ...A.scope, idpOrgId: A.idpOrgId, roleKeys: ['accountant'] })
  ).userId;
  U.mgmt = (
    await createStaffUser(appPool, { ...A.scope, idpOrgId: A.idpOrgId, roleKeys: ['management'] })
  ).userId;
  U.proc = (
    await createStaffUser(appPool, { ...A.scope, idpOrgId: A.idpOrgId, roleKeys: ['procurement'] })
  ).userId;
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

const finance = () => principalFor(A.scope, U.fin, 'finance');

describe('aging', () => {
  it('I1 aging needs no data to answer', async () => {
    const empty = await createTenantWithEntity(appPool);
    const scope = { tenantId: empty.tenantId, organizationId: empty.organizationId };
    const userId = (
      await createStaffUser(appPool, { ...scope, idpOrgId: empty.idpOrgId, roleKeys: ['finance'] })
    ).userId;
    const service = serviceFor(principalFor(scope, userId, 'finance'), scope);
    const report = await service.aging({});
    expect(report.asOf).toBe(TODAY);
    expect(report.rows).toEqual([]);
    expect(report.totalsNpr).toEqual({
      current: '0.00',
      d1_30: '0.00',
      d31_60: '0.00',
      d61_90: '0.00',
      d91_plus: '0.00',
    });
  });

  it('I2 aging lists only approved payable bills of the acting entity', async () => {
    const vendorA = await vendor('Entity A Co');
    await bill(vendorA, { amount: '100.00', dueDate: day(5) });
    const vendorB = await vendor('Entity B Co', [scopeB]);
    await bill(vendorB, { amount: '900.00', dueDate: day(5), scope: scopeB });
    const report = await agingOf(finance());
    expect(report.rows.map((row) => row.vendor.name)).toContain('Entity A Co');
    expect(report.rows.map((row) => row.vendor.name)).not.toContain('Entity B Co');
  });

  it('I3 aging reconciles to bills less payments', async () => {
    const vendorId = await vendor('Reconcile Co');
    const { itemId } = await bill(vendorId, { amount: '1000.00', dueDate: day(-15) });
    await payoutItem(vendorId, '400.00', TODAY, itemId);
    const report = await agingOf(finance());
    const row = report.rows.find((r) => r.vendor.name === 'Reconcile Co');
    expect(row?.buckets.d1_30).toBe('600.00');
    expect(row?.totalOpen).toBe('600.00');
  });

  it('I4 the aging total equals the open payable items per currency', async () => {
    const vendorId = await vendor('Parity Co');
    const npr = [
      await bill(vendorId, { amount: '300.00', dueDate: day(5) }),
      await bill(vendorId, { amount: '500.00', dueDate: day(-10) }),
      await bill(vendorId, { amount: '700.00', dueDate: day(-95) }),
    ];
    await payoutItem(vendorId, '100.00', TODAY, npr[0]!.itemId);
    await payoutItem(vendorId, '250.00', TODAY, npr[2]!.itemId);
    const inr = [
      await bill(vendorId, { amount: '100.00', currency: 'INR', dueDate: day(5) }),
      await bill(vendorId, { amount: '200.00', currency: 'INR', dueDate: day(-40) }),
    ];
    await payoutItem(vendorId, '50.00', TODAY, inr[1]!.itemId, 'INR');

    const report = await agingOf(finance());
    const { rows: balances } = await ownerPool.query<{ currency: string; open: string }>(
      `SELECT currency, sum(open_amount)::numeric(18,2)::text AS open
         FROM app.open_item_balances
        WHERE tenant_id = $1 AND organization_id = $2 AND side = 'payable' AND direction = 'credit'
        GROUP BY currency`,
      [A.scope.tenantId, A.scope.organizationId],
    );
    expect(balances.map((b) => b.currency).sort()).toEqual(['INR', 'NPR']);
    for (const balance of balances) {
      const aging = report.rows
        .filter((row) => row.currency === balance.currency)
        .reduce((sum, row) => sum + Number(row.totalOpen), 0);
      expect(aging.toFixed(2)).toBe(balance.open);
    }
  });

  it('I5 an earlier as-of date ignores later payments and later bills', async () => {
    const vendorId = await vendor('Earlier Co');
    const first = await bill(vendorId, {
      amount: '1000.00',
      invoiceDate: day(-30),
      dueDate: day(-30),
    });
    await payoutItem(vendorId, '400.00', TODAY, first.itemId);
    await bill(vendorId, { amount: '250.00', invoiceDate: TODAY, dueDate: TODAY });
    const report = await agingOf(finance(), { asOf: day(-1) });
    const row = report.rows.find((r) => r.vendor.name === 'Earlier Co');
    expect(row?.totalOpen).toBe('1000.00');
    expect(row?.buckets.d1_30).toBe('1000.00');
  });

  it('I6 an as-of date after today is refused', async () => {
    const { status, body } = await errorOf(agingOf(finance(), { asOf: day(1) }));
    expect(status).toBe(400);
    expect(body).toMatchObject({ message: 'The aging date cannot be after today' });
  });

  it('I7 vendor, currency and project filters narrow the rows', async () => {
    const one = await vendor('Filter One Co');
    const two = await vendor('Filter Two Co');
    await bill(one, { amount: '110.00', dueDate: day(5) });
    await bill(two, { amount: '220.00', currency: 'INR', dueDate: day(5) });
    const { projectId, purchaseOrderId } = await projectWithPo(one);
    await bill(one, { amount: '330.00', dueDate: day(5), purchaseOrderId });

    const byVendor = await agingOf(finance(), { vendorId: two });
    expect(byVendor.rows.map((r) => r.vendor.name)).toEqual(['Filter Two Co']);

    const byCurrency = await agingOf(finance(), { currency: 'INR' });
    expect(byCurrency.rows.every((r) => r.currency === 'INR')).toBe(true);

    const byProject = await agingOf(finance(), { projectId });
    expect(byProject.rows.map((r) => r.vendor.name)).toEqual(['Filter One Co']);
    expect(byProject.rows[0]?.totalOpen).toBe('330.00');
  });

  it('I8 export writes one audit row', async () => {
    const vendorId = await vendor('Export Co');
    await bill(vendorId, { amount: '400.00', dueDate: day(5) });
    await agingOf(finance(), {});
    const before = await ownerPool.query(
      `SELECT id FROM audit.audit_events WHERE tenant_id = $1 AND action = 'payables.aging.exported'`,
      [A.scope.tenantId],
    );
    expect(before.rowCount).toBe(0);

    await agingOf(finance(), { export: '1' });
    const after = await ownerPool.query<{ action: string; entity_type: string; entity_id: string }>(
      `SELECT action, entity_type, entity_id FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'payables.aging.exported'`,
      [A.scope.tenantId],
    );
    expect(after.rowCount).toBe(1);
    expect(after.rows[0]).toEqual({
      action: 'payables.aging.exported',
      entity_type: 'open_items',
      entity_id: A.scope.organizationId,
    });
  });
});

describe('due', () => {
  it('I9 the due list filters by due dates', async () => {
    const vendorId = await vendor('Due Dates Co');
    await bill(vendorId, { amount: '100.00', dueDate: day(-40) });
    const inside = await bill(vendorId, { amount: '200.00', dueDate: day(-10) });
    await bill(vendorId, { amount: '300.00', dueDate: day(10) });
    const { rows, total } = await dueOf(finance(), {
      dueFrom: day(-20),
      dueTo: day(0),
    });
    const mine = rows.filter((row) => row.vendor.name === 'Due Dates Co');
    expect(mine.map((row) => row.openItemId)).toEqual([inside.itemId]);
    expect(mine[0]?.outstanding).toBe('200.00');
    expect(total).toBeGreaterThanOrEqual(1);
  });

  it('I10 the due list filters by currency', async () => {
    const vendorId = await vendor('Due Currency Co');
    await bill(vendorId, { amount: '100.00', dueDate: day(-5) });
    const inr = await bill(vendorId, { amount: '100.00', currency: 'INR', dueDate: day(-5) });
    const { rows } = await dueOf(finance(), { currency: 'INR' });
    expect(rows.every((row) => row.currency === 'INR')).toBe(true);
    expect(rows.map((row) => row.openItemId)).toContain(inr.itemId);
  });

  it('I11 the due list filters by vendor', async () => {
    const one = await vendor('Due Vendor One');
    const two = await vendor('Due Vendor Two');
    const first = await bill(one, { amount: '100.00', dueDate: day(-5) });
    await bill(two, { amount: '100.00', dueDate: day(-5) });
    const { rows } = await dueOf(finance(), { vendorId: one });
    expect(rows.map((row) => row.openItemId)).toEqual([first.itemId]);
    expect(rows[0]?.vendor.name).toBe('Due Vendor One');
  });

  it('I12 the due list filters by project', async () => {
    const vendorId = await vendor('Due Project Co');
    const { projectId, purchaseOrderId } = await projectWithPo(vendorId);
    const onProject = await bill(vendorId, {
      amount: '100.00',
      dueDate: day(-5),
      purchaseOrderId,
    });
    await bill(vendorId, { amount: '100.00', dueDate: day(-5) });
    const { rows } = await dueOf(finance(), { projectId });
    expect(rows.map((row) => row.openItemId)).toEqual([onProject.itemId]);
    expect(rows[0]?.projectId).toBe(projectId);
  });

  it('I13 requested is the unpaid part of claiming requests', async () => {
    const vendorId = await vendor('Claimed Co');
    const vendorBankId = await bank(vendorId);
    const billOne = await bill(vendorId, { amount: '1000.00', dueDate: day(-5) });
    await requestFor(vendorId, vendorBankId, billOne.itemId, '300.00');
    const { rows } = await dueOf(finance(), { vendorId });
    const row = rows.find((r) => r.openItemId === billOne.itemId);
    expect(row?.outstanding).toBe('1000.00');
    expect(row?.requested).toBe('300.00');
    expect(row?.payable).toBe('700.00');
  });

  it('I14 the due list refuses a caller with neither permission and marks a vendor without a bank account on hold', async () => {
    const noPayables = principalFor(
      A.scope,
      U.acct,
      'accountant',
      new Map<Permission, Scope>([['ar.read', 'all']]),
    );
    const { status } = await errorOf(dueOf(noPayables));
    expect(status).toBe(403);

    const vendorWithBank = await vendor('Banked Vendor Co');
    await bank(vendorWithBank);
    const bankedBill = await bill(vendorWithBank, { amount: '100.00', dueDate: day(-5) });
    const heldVendor = await vendor('Held Vendor Co');
    const heldBill = await bill(heldVendor, { amount: '100.00', dueDate: day(-5) });

    const requester = principalFor(
      A.scope,
      U.fin,
      'finance',
      new Map<Permission, Scope>([
        ['payables.payment.request', 'all'],
        ['payables.bill.read', 'all'],
      ]),
    );
    const { rows } = await dueOf(requester);
    const banked = rows.find((r) => r.openItemId === bankedBill.itemId);
    const held = rows.find((r) => r.openItemId === heldBill.itemId);
    expect(banked?.onHold).toBe(false);
    expect(held?.onHold).toBe(true);
  });
});

describe('vendorStatement', () => {
  it('I15 the statement lists bills, payments and advances with balances', async () => {
    const vendorId = await vendor('Statement Co');
    const billOne = await bill(vendorId, { amount: '1000.00', invoiceDate: day(-30), dueDate: day(-30) });
    await payoutItem(vendorId, '400.00', day(-10), billOne.itemId);
    await payoutItem(vendorId, '200.00', day(-5), null);
    const statements = await serviceFor(finance()).vendorStatement(vendorId, {
      from: day(-30),
      to: TODAY,
    });
    expect(statements).toHaveLength(1);
    const [statement] = statements;
    expect(statement?.lines.map((line) => line.kind)).toEqual(['bill', 'payment', 'payment']);
    expect(statement?.lines.map((line) => line.balance)).toEqual([
      '1000.00',
      '600.00',
      '400.00',
    ]);
    expect(statement?.advanceBalance).toBe('200.00');
    expect(statement?.closing).toBe('400.00');
  });

  it('I16 the statement opening balance covers what came before from', async () => {
    const vendorId = await vendor('Opening Co');
    const billOne = await bill(vendorId, { amount: '1000.00', invoiceDate: day(-30), dueDate: day(-30) });
    await payoutItem(vendorId, '400.00', day(-10), billOne.itemId);
    await payoutItem(vendorId, '200.00', day(-5), null);
    const [statement] = await serviceFor(finance()).vendorStatement(vendorId, {
      from: day(-9),
      to: TODAY,
    });
    expect(statement?.opening).toBe('600.00');
    expect(statement?.lines).toHaveLength(1);
    expect(statement?.closing).toBe('400.00');
  });

  it('I17 the statement answers one entry per currency', async () => {
    const vendorId = await vendor('Currency Statement Co');
    await bill(vendorId, { amount: '100.00', invoiceDate: day(-20), dueDate: day(-20) });
    await bill(vendorId, {
      amount: '40.00',
      currency: 'INR',
      invoiceDate: day(-20),
      dueDate: day(-20),
    });
    const statements = await serviceFor(finance()).vendorStatement(vendorId, {
      from: day(-20),
      to: TODAY,
    });
    expect(statements.map((statement) => statement.currency)).toEqual(['NPR', 'INR']);
  });

  it('I18 the statement of an unknown vendor or one of another entity is 404', async () => {
    const missing = await errorOf(
      serviceFor(finance()).vendorStatement(randomUUID(), { from: day(-30), to: TODAY }),
    );
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ message: 'Vendor not found' });

    const otherEntity = await vendor('Other Entity Co', [scopeB]);
    const foreign = await errorOf(
      serviceFor(finance()).vendorStatement(otherEntity, { from: day(-30), to: TODAY }),
    );
    expect(foreign.status).toBe(404);
  });

  it('I19 a statement export writes one audit row', async () => {
    const vendorId = await vendor('Statement Export Co');
    await bill(vendorId, { amount: '100.00', invoiceDate: day(-20), dueDate: day(-20) });
    await serviceFor(finance()).vendorStatement(vendorId, { from: day(-30), to: TODAY, export: '1' });
    const rows = await ownerPool.query<{ action: string; entity_id: string }>(
      `SELECT action, entity_id FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'payables.vendor_statement.exported'`,
      [A.scope.tenantId],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]?.entity_id).toBe(vendorId);
  });

  it('I20 from after to is refused', async () => {
    const vendorId = await vendor('Bad Period Co');
    const { status, body } = await errorOf(
      serviceFor(finance()).vendorStatement(vendorId, { from: TODAY, to: day(-1) }),
    );
    expect(status).toBe(400);
    expect(body).toMatchObject({ message: 'The end date must be on or after the start date' });
  });
});

describe('module', () => {
  it('I21 the module registers the Finance group and the payables aging link', () => {
    const principal = finance();
    // The module's own onModuleInit against the real ReportsService: the hub then lists the link for an ap.read holder.
    const reports = new ReportsService(db, {
      current: () => ({ scope: A.scope, actor: actorOf(principal.userId), principal }),
    } as never);
    new PayablesAgingModule(reports).onModuleInit();
    const item = reports
      .list()
      .find((entry) => entry.key === 'payables_aging');
    expect(item).toMatchObject({
      title: 'Payables aging',
      groupHeading: 'Finance',
      href: '/payables/aging',
    });
  });

  it('I22 each route carries one permission marker', () => {
    const proto = PayablesAgingController.prototype;
    expect(Reflect.getMetadata(CAN_KEY, proto.report)).toBe('ap.read');
    expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, proto.due)).toBe(true);
    expect(Reflect.getMetadata(CAN_KEY, proto.statement)).toBe('ap.read');
    // Exactly one marker per route: defined for one key means absent for the other.
    for (const handler of [proto.report, proto.due, proto.statement]) {
      expect(Reflect.getMetadata(CAN_KEY, handler) === undefined).not.toBe(
        Reflect.getMetadata(ANY_AUTHENTICATED_KEY, handler) === undefined,
      );
    }
  });
});
