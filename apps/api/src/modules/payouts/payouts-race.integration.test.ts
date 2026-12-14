// Race tests of payments made (P7 unit F11, K1 and K2) on a real Postgres (Testcontainers, needs Docker): two
// confirms of one payout at once, and a confirm racing a void of the bill it pays. Same harness as
// payouts.integration.test.ts (real services, faked caller and authz.assert); each leg runs with its own service and
// caller, so the parallel legs share nothing in memory.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payouts/payouts-race.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RecordPayoutBody,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createCompanyBankAccount,
  createCostCenter,
  createDepartment,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  payouts,
  postingEvents,
  vendorBills,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import type { CoreConfig } from '../../platform/config/config';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EventsService } from '../../platform/events/events.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { ApprovalsService } from '../approvals/requests.service';
import { LedgerService } from '../ledger/ledger.service';
import { VendorBillsService } from '../payables/bills/vendor-bills.service';
import { PayoutReadService } from './payout-read.service';
import { PayoutsService } from './payouts.service';
import { VendorPayeeHandler } from './vendor-payee.handler';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
const PAID_ON = '2026-11-20';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
const ledger = new LedgerService();

/** One tenant (and its default entity) the tests act in. */
interface World {
  scope: TxScope;
  idpOrgId: string;
  /** The active NPR company bank account requests pay from. */
  bank: string;
  expense: string;
  exempt: string;
}

let A: World;
/** A tenant where only the Founder holds payables.payout.confirm (I14, I15). */
let F: World;
/** Entity B of tenant A. */
let scopeB: TxScope;
let deptA = '';

const U = { acct: '', acct2: '', fin: '', fin2: '', proc: '', mgmt: '', req: '' };
const FU = { founder: '', acct: '' };
/** notifyRole's directory: the users of each role, per tenant. */
const roleMembers = new Map<string, Partial<Record<RoleKey, string[]>>>();

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

function callerFor(scope: TxScope, userId: string, role: RoleKey) {
  const principal: Principal = {
    userId,
    zitadelUserId: `z-${userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: grantsOf(role),
  };
  const caller = {
    current: () => ({
      scope,
      actor: { kind: 'user' as const, id: userId, correlationId: 'test-corr' },
      principal,
    }),
  };
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      const d = can(principal, action, ref);
      if (!d.allowed) {
        throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
      }
    },
  };
  return { caller, authz };
}

const directory = {
  userIdsWithRole: (scope: TxScope, role: RoleKey) =>
    Promise.resolve(roleMembers.get(scope.tenantId)?.[role] ?? []),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

/** A PayoutsService whose caller is pinned to one user, so parallel calls never share a mutable caller. */
function payoutsAs(userId: string, role: RoleKey, w: World = A): PayoutsService {
  const { caller, authz } = callerFor(w.scope, userId, role);
  const audit = new AuditService(db);
  const notify = new NotifyService(db, {} as CoreConfig, directory, {
    add: () => Promise.resolve(),
  } as never);
  const service = new PayoutsService(
    db,
    audit,
    authz as unknown as AuthzService,
    caller,
    {} as never,
    new EventsService(),
    ledger,
    new MoneyService(db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
    notify,
    new NumberingService(),
    new PayoutReadService(db),
  );
  service.registerPayeeHandler(new VendorPayeeHandler(ledger));
  return service;
}

function billsAs(userId: string, role: RoleKey, w: World = A): VendorBillsService {
  const { caller } = callerFor(w.scope, userId, role);
  const audit = new AuditService(db);
  const notify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  const approvals = new ApprovalsService(db, audit, notify, directory, caller, () => now);
  return new VendorBillsService(
    db,
    approvals,
    audit,
    new SettingsService(db),
    caller,
    () => now,
    ledger,
  );
}

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), async (tx) => await tx.execute(q));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>, scope: TxScope = A.scope) =>
  withTx(db, scope, systemActor('test'), async (tx) => await fn(tx));

async function newWorld(): Promise<World> {
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const bank = (
    await createCompanyBankAccount(appPool, { ...scope, name: 'Operating', last4: 'OPA1' })
  ).id;
  const expense = (await createExpenseAccount(appPool, scope)).id;
  const { rows } = await exec(
    scope,
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scope.tenantId}, 'EXEMPT', 'Exempt', 'exempt', 0, false, '2020-01-01') RETURNING id`,
  );
  const exempt = (rows[0] as { id: string }).id;
  return { scope, idpOrgId: tenant.idpOrgId, bank, expense, exempt };
}

const staffIn = async (w: World, roleKey: RoleKey) =>
  (await createStaffUser(appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: [roleKey] }))
    .userId;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 10 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });

  A = await newWorld();
  const otherEntityId = randomUUID();
  await exec(
    A.scope,
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${otherEntityId}, ${A.scope.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
  );
  scopeB = { tenantId: A.scope.tenantId, organizationId: otherEntityId };
  U.acct = await staffIn(A, 'accountant');
  U.acct2 = await staffIn(A, 'accountant');
  U.fin = await staffIn(A, 'finance');
  U.fin2 = await staffIn(A, 'finance');
  U.proc = await staffIn(A, 'procurement');
  U.mgmt = await staffIn(A, 'management');
  U.req = await staffIn(A, 'operations_officer');
  deptA = (await createDepartment(appPool, A.scope)).departmentId;
  roleMembers.set(A.scope.tenantId, { finance: [U.fin, U.fin2], accountant: [U.acct, U.acct2] });

  F = await newWorld();
  FU.founder = await staffIn(F, 'founder');
  FU.acct = await staffIn(F, 'accountant');
  roleMembers.set(F.scope.tenantId, { founder: [FU.founder], accountant: [FU.acct] });
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

// ---------------------------------------------------------------------------------------- helpers

const bodyOf = (e: HttpException) =>
  e.getResponse() as { code?: string; reason?: string; details?: Record<string, unknown> };
const codeOf = (e: HttpException) => bodyOf(e).code;

let panSeq = 0;
interface Vendor {
  vendorId: string;
  vendorBankId: string;
}
/** An approved vendor with an account in the world's entity (and entity B in A) and a vendor bank account. */
async function vendor(w: World = A): Promise<Vendor> {
  const { partyId } = await createParty(appPool, {
    tenantId: w.scope.tenantId,
    kind: 'vendor',
    organizationId: w.scope.organizationId,
  });
  const maker = w === A ? U.proc : FU.acct;
  const checker = w === A ? U.mgmt : FU.founder;
  await exec(
    w.scope,
    sql`INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
        VALUES (${partyId}, ${w.scope.tenantId}, ${`Vendor ${partyId.slice(0, 6)}`},
                ${String(600_000_000 + (panSeq += 1))}, 'approved', ${maker}, ${checker})`,
  );
  for (const s of w === A ? [A.scope, scopeB] : [w.scope]) {
    await exec(
      s,
      sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
          VALUES (${s.tenantId}, ${s.organizationId}, ${partyId}, true)`,
    );
  }
  const vendorBankId = randomUUID();
  await exec(
    w.scope,
    sql`INSERT INTO app.vendor_bank_accounts (id, tenant_id, vendor_id, bank_name, account_name,
          account_number_enc, account_fingerprint, last4, status, proposed_by, proposed_via)
        VALUES (${vendorBankId}, ${w.scope.tenantId}, ${partyId}, 'Nabil Bank', 'Vendor Pvt Ltd',
                decode('00', 'hex'), ${`fp-${randomUUID()}`}, '4321', 'proposed', ${maker}, 'staff')`,
  );
  return { vendorId: partyId, vendorBankId };
}

interface Bill {
  billId: string;
  openItemId: string;
  number: string;
  payable: string;
}
/** A bill of one exempt line of `amount`, entered by an accountant, then approved, numbered and posted by hand. */
async function approvedBill(v: Vendor, w: World = A, amount = '1000.00'): Promise<Bill> {
  const enterer = w === A ? U.acct : FU.acct;
  const { rows } = await exec(
    w.scope,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, 'vendor_bill_intake', ${v.vendorId})
        RETURNING id`,
  );
  const bill = await billsAs(enterer, 'accountant', w).create(
    {
      vendorPartyId: v.vendorId,
      kind: 'bill',
      vendorInvoiceNo: `INV-${randomUUID().slice(0, 8)}`,
      invoiceDate: '2026-11-09',
      currency: 'NPR',
      documentId: (rows[0] as { id: string }).id,
      lines: [{ accountId: w.expense, quantity: '1', unitPrice: amount, taxCodeId: w.exempt }],
    },
    randomUUID(),
  );
  expect(bill.payableTotal).toBe(amount);
  const number = `BILL-${randomUUID().slice(0, 8)}`;
  await exec(
    w.scope,
    sql`UPDATE app.vendor_bills SET status = 'approved', number = ${number} WHERE id = ${bill.id}`,
  );
  const { item } = await withTx(
    db,
    w.scope,
    systemActor('test'),
    async (tx) =>
      await ledger.openItem(tx, w.scope, systemActor('test'), {
        side: 'payable',
        direction: 'credit',
        partyId: v.vendorId,
        sourceType: 'vendor_bill',
        sourceId: bill.id,
        currency: 'NPR',
        amount,
        amountNpr: amount,
        fxRate: '1',
        accountingDate: '2026-11-09',
        documentDate: '2026-11-09',
      }),
  );
  return { billId: bill.id, openItemId: item.id, number, payable: amount };
}

/** An issued PO of the vendor in entity A (an advance request must name one). */
async function purchaseOrder(vendorId: string): Promise<string> {
  const prId = randomUUID();
  await exec(
    A.scope,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
          requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
        VALUES (${prId}, ${A.scope.tenantId}, ${A.scope.organizationId}, 'goods', ${deptA}, ${U.req},
                ${(await createCostCenter(appPool, A.scope)).costCenterId}, 'Advance', '2026-12-01', 'FIN-2083', 'NPR')`,
  );
  await exec(
    A.scope,
    sql`UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = 1000,
          estimated_total_npr = 1000, number = ${`PR-P-${prId.slice(0, 8)}`} WHERE id = ${prId}`,
  );
  const id = randomUUID();
  const seq = (panSeq += 1);
  await exec(
    A.scope,
    sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
          purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
          approved_total_npr, approved_band, created_by)
        VALUES (${id}, ${A.scope.tenantId}, ${A.scope.organizationId}, ${`PO-P-${seq}`}, ${seq}, '2082/83',
                ${prId}, ${vendorId}, 'NPR', 30, 1000, 1, 1000, 'base', ${U.proc})`,
  );
  return id;
}

interface Request {
  requestId: string;
  lineIds: string[];
}
/** A payment request of `status` with one line per allocation (raw SQL fixture, as vendor-bills-void does). */
async function requestFor(
  v: Vendor,
  allocations: { openItemId: string; amount: string }[],
  options: {
    w?: World;
    status?: 'pending_approval' | 'approved';
    paymentType?: 'settlement' | 'advance';
  } = {},
): Promise<Request> {
  const w = options.w ?? A;
  const requester = w === A ? U.fin2 : FU.founder;
  const requestId = randomUUID();
  const total = allocations
    .reduce((sum, a) => sum + Math.round(Number(a.amount) * 100), 0)
    .toString();
  const poId = options.paymentType === 'advance' ? await purchaseOrder(v.vendorId) : null;
  await exec(
    w.scope,
    sql`INSERT INTO app.payment_requests (id, tenant_id, organization_id, vendor_id, payment_type, currency,
          total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by,
          purchase_order_id)
        VALUES (${requestId}, ${w.scope.tenantId}, ${w.scope.organizationId}, ${v.vendorId},
                ${options.paymentType ?? 'settlement'}, 'NPR', ${total}::numeric / 100, ${w.bank},
                ${v.vendorBankId}, '4321', ${options.status ?? 'approved'}, ${requester}, ${poId})`,
  );
  const lineIds: string[] = [];
  for (const [index, a] of allocations.entries()) {
    const { rows } = await exec(
      w.scope,
      sql`INSERT INTO app.payment_request_lines (tenant_id, organization_id, payment_request_id, line_no,
            open_item_id, amount)
          VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${requestId}, ${index + 1},
                  ${a.openItemId}, ${a.amount}) RETURNING id`,
    );
    lineIds.push((rows[0] as { id: string }).id);
  }
  return { requestId, lineIds };
}

/** A fresh vendor, one 1,000.00 bill and an approved request with one 1,000.00 line on it. */
async function payable(w: World = A): Promise<{ v: Vendor; bill: Bill; req: Request }> {
  const v = await vendor(w);
  const bill = await approvedBill(v, w);
  const req = await requestFor(v, [{ openItemId: bill.openItemId, amount: '1000.00' }], { w });
  return { v, bill, req };
}

/** A proof file uploaded for the payment request (owner type `payout`, owner id = the request id). */
async function proof(
  requestId: string,
  status: 'clean' | 'quarantined' = 'clean',
  w: World = A,
): Promise<string> {
  const { rows } = await exec(
    w.scope,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, 'payout', ${requestId}) RETURNING id`,
  );
  const documentId = (rows[0] as { id: string }).id;
  await exec(
    w.scope,
    sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
          declared_mime, size_bytes, storage_key, status)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${documentId}, 1, 'slip.pdf',
                'application/pdf', 1024, ${`${w.scope.tenantId}/${randomUUID()}`}, ${status})`,
  );
  return documentId;
}

const recordBody = (
  req: Request,
  amount: string,
  over: Partial<RecordPayoutBody> = {},
): RecordPayoutBody => ({
  paymentRequestId: req.requestId,
  method: 'bank_transfer',
  paidOn: PAID_ON,
  lines: [{ sourceKind: 'payment_request_line', paymentRequestLineId: req.lineIds[0], amount }],
  ...over,
});

const payoutRow = async (id: string, w: World = A) =>
  (await read((tx) => tx.select().from(payouts).where(eq(payouts.id, id)), w.scope))[0]!;
const billStatus = async (id: string, w: World = A) =>
  (
    await read(
      (tx) =>
        tx.select({ status: vendorBills.status }).from(vendorBills).where(eq(vendorBills.id, id)),
      w.scope,
    )
  )[0]!.status;

const postingEventsOf = (sourceId: string, event: string, w: World = A) =>
  read(
    (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(and(eq(postingEvents.sourceId, sourceId), eq(postingEvents.event, event))),
    w.scope,
  );

// ---------------------------------------------------------------------------------------- races

/** The PV numbers issued in tenant A so far. */
async function pvIssued(): Promise<number> {
  const { rows } = await exec(
    A.scope,
    sql`SELECT coalesce(sum(next_value - 1), 0)::int AS n FROM app.number_series
        WHERE tenant_id = ${A.scope.tenantId} AND key = 'PV'`,
  );
  return (rows[0] as { n: number }).n;
}

/** Settles `promises`, or fails when they take longer than `ms` (a deadlock or a lock wait that never ends). */
async function settledWithin(ms: number, promises: Promise<unknown>[]) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`not settled within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([Promise.allSettled(promises), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

describe('two commands at once', () => {
  it('K1 two confirms at once: exactly one wins', async () => {
    const { req } = await payable();
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    const issuedBefore = await pvIssued();

    const settled = await settledWithin(10_000, [
      payoutsAs(U.fin, 'finance').confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
      payoutsAs(U.fin2, 'finance').confirmCommand(
        recorded.id,
        { expectedVersion: 1 },
        randomUUID(),
      ),
    ]);

    const won = settled.filter((s) => s.status === 'fulfilled');
    const lost = settled.filter((s) => s.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    const reason = (lost[0] as PromiseRejectedResult).reason as unknown;
    expect(reason).toBeInstanceOf(HttpException);
    expect((reason as HttpException).getStatus()).toBe(409);
    expect(['conflict', 'invalid_transition']).toContain(codeOf(reason as HttpException));
    expect(await pvIssued()).toBe(issuedBefore + 1);
    expect(await postingEventsOf(recorded.id, 'vendor_payment_made')).toHaveLength(1);
    const row = await payoutRow(recorded.id);
    expect(row.status).toBe('confirmed');
    expect(row.number).toMatch(/^PV-.+-\d{5}$/);
  });

  it('K2 confirm and bill void at once do not deadlock', async () => {
    const { bill, req } = await payable();
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );

    const settled = await settledWithin(10_000, [
      payoutsAs(U.fin, 'finance').confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
      billsAs(U.acct, 'accountant').void(bill.billId, { reason: 'Entered twice' }, randomUUID()),
    ]);

    expect(settled.filter((s) => s.status === 'fulfilled').length).toBeLessThanOrEqual(1);
    for (const s of settled) {
      if (s.status === 'fulfilled') continue;
      // A refusal, never a deadlock (40P01) or another database error.
      expect(s.reason).toBeInstanceOf(HttpException);
      expect((s.reason as HttpException).getStatus()).toBe(409);
    }
    const status = await billStatus(bill.billId);
    if (settled[0]!.status === 'fulfilled') expect(status).toBe('partially_paid');
    else if (settled[1]!.status === 'fulfilled') expect(status).toBe('voided');
    else expect(status).toBe('approved');
  });
});

/** Exactly one leg won; the other was refused with `status` and `code`. */
function expectOneWinner(settled: PromiseSettledResult<unknown>[], status: number, code: string) {
  expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
  const lost = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
  expect(lost).toHaveLength(1);
  const reason = lost[0]!.reason as unknown;
  expect(reason).toBeInstanceOf(HttpException);
  expect((reason as HttpException).getStatus()).toBe(status);
  expect(codeOf(reason as HttpException)).toBe(code);
}

describe('two records or proof links at once', () => {
  it('K3 two records with the same bank reference on one account at once: exactly one wins', async () => {
    const one = await payable();
    const two = await payable();

    const settled = await settledWithin(10_000, [
      payoutsAs(U.acct, 'accountant').record(
        recordBody(one.req, '100.00', { bankReference: 'TX 900' }),
        randomUUID(),
      ),
      payoutsAs(U.acct2, 'accountant').record(
        recordBody(two.req, '100.00', { bankReference: ' tx  900 ' }),
        randomUUID(),
      ),
    ]);

    expectOneWinner(settled, 409, 'DUPLICATE_BANK_REFERENCE');
    const { rows } = await exec(
      A.scope,
      sql`SELECT count(*)::int AS n FROM app.payouts
          WHERE from_bank_account_id = ${A.bank} AND status IN ('recorded', 'confirmed')
            AND lower(btrim(regexp_replace(bank_reference, '[[:space:]]+', ' ', 'g'))) = 'tx 900'`,
    );
    expect((rows[0] as { n: number }).n).toBe(1);
  });

  it('K4 one ordinary proof added to two payouts at once: exactly one links', async () => {
    const { req } = await payable();
    const recorder = payoutsAs(U.acct, 'accountant');
    const a = await recorder.record(recordBody(req, '100.00'), randomUUID());
    const b = await recorder.record(recordBody(req, '100.00'), randomUUID());
    const p = await proof(req.requestId);

    const settled = await settledWithin(10_000, [
      payoutsAs(U.acct, 'accountant').addProof(a.id, { documentId: p }, randomUUID()),
      payoutsAs(U.acct, 'accountant').addProof(b.id, { documentId: p }, randomUUID()),
    ]);

    expectOneWinner(settled, 422, 'PAYOUT_PROOF_INVALID');
    const { rows } = await exec(
      A.scope,
      sql`SELECT count(*)::int AS n FROM app.payout_proofs WHERE document_id = ${p}`,
    );
    expect((rows[0] as { n: number }).n).toBe(1);
  });
});
