// PayoutReadService.listForBill (P7 unit F11, L1 to L3) on a real Postgres (Testcontainers, needs Docker): a
// bill's confirmed payouts with the bill's share of each, nothing for recorded, rejected or reversed payouts, and
// nothing for a bill of another entity. Same harness as payouts.integration.test.ts.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payouts/payout-read.integration.test.ts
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
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import type { CoreConfig } from '../../platform/config/config';
import type { Db } from '../../platform/db/db.module';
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

// ---------------------------------------------------------------------------------------- listForBill

describe('listForBill', () => {
  /** L1's bill, which has a confirmed payout; L3 reads it from entity B. */
  let paidBill: Bill | undefined;

  it('L1 listForBill returns the bill confirmed payouts with the bill share', async () => {
    const v = await vendor();
    const bill1 = await approvedBill(v);
    const bill2 = await approvedBill(v);
    const req = await requestFor(v, [
      { openItemId: bill1.openItemId, amount: '1000.00' },
      { openItemId: bill2.openItemId, amount: '1000.00' },
    ]);
    const recorded = await payoutsAs(U.acct, 'accountant').record(
      recordBody(req, '400.00', {
        bankReference: `L1-${randomUUID().slice(0, 8)}`,
        lines: [
          {
            sourceKind: 'payment_request_line',
            paymentRequestLineId: req.lineIds[0],
            amount: '300.00',
          },
          {
            sourceKind: 'payment_request_line',
            paymentRequestLineId: req.lineIds[1],
            amount: '100.00',
          },
        ],
        proofDocumentIds: [await proof(req.requestId)],
      }),
      randomUUID(),
    );
    const confirmed = await payoutsAs(U.fin, 'finance').confirmCommand(
      recorded.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    const paid = confirmed.id;
    paidBill = bill1;

    const view = await new PayoutReadService(db).listForBill(A.scope, bill1.billId);
    expect(view).toEqual([
      {
        payoutId: paid,
        number: confirmed.number,
        paidOn: PAID_ON,
        currency: 'NPR',
        amount: '300.00',
        bankReference: confirmed.bankReference,
        taxWithheld: '0.00',
      },
    ]);
    const other = await new PayoutReadService(db).listForBill(A.scope, bill2.billId);
    expect(other.map((r) => [r.payoutId, r.amount])).toEqual([[paid, '100.00']]);
  });

  it('L2 recorded, rejected and reversed payouts are left out', async () => {
    const { bill, req } = await payable();
    const recorder = payoutsAs(U.acct, 'accountant');
    const confirmer = payoutsAs(U.fin, 'finance');
    await recorder.record(recordBody(req, '100.00'), randomUUID());
    const toReject = await recorder.record(recordBody(req, '100.00'), randomUUID());
    await confirmer.reject(toReject.id, { expectedVersion: 1, reason: 'Wrong' }, randomUUID());
    const toReverse = await recorder.record(
      recordBody(req, '100.00', { proofDocumentIds: [await proof(req.requestId)] }),
      randomUUID(),
    );
    const confirmed = await confirmer.confirmCommand(
      toReverse.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    await confirmer.reverseCommand(
      toReverse.id,
      { expectedVersion: confirmed.version, reason: 'Bank returned it' },
      randomUUID(),
    );

    expect(await new PayoutReadService(db).listForBill(A.scope, bill.billId)).toEqual([]);
  });

  it('L3 a bill of another entity gives nothing', async () => {
    const bill = paidBill ?? (await approvedBill(await vendor()));
    expect(await new PayoutReadService(db).listForBill(scopeB, bill.billId)).toEqual([]);
  });
});
