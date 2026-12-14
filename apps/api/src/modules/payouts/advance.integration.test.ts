// Vendor advances over real Postgres: requests, approval routing, payouts, ledger items and applications.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payouts/advance.integration.test.ts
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
  approvalRequests,
  approvalSteps,
  createCompanyBankAccount,
  createCostCenter,
  createDepartment,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  openItemAllocations,
  openItems,
  paymentRequestLines,
  paymentRequests,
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
import { DocumentsService } from '../../platform/documents/documents.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { ApprovalsAdminService } from '../approvals/admin.service';
import { ApprovalsService } from '../approvals/requests.service';
import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../test/support/second-person';
import { LedgerService } from '../ledger/ledger.service';
import { VendorBillsService } from '../payables/bills/vendor-bills.service';
import {
  PAYMENT_REQUEST_DOCUMENT_TYPE,
  PAYMENT_REQUEST_WORKFLOW_SPEC,
} from '../payables/payment-requests/payment-request.rules';
import { PaymentRequestSubject } from '../payables/payment-requests/payment-request.subject';
import { PaymentRequestsService } from '../payables/payment-requests/payment-requests.service';
import { VendorBankService } from '../vendors/bank/bank.service';
import { PayoutAdvanceCaller } from './advance.caller';
import { PayoutAdvanceService } from './advance.service';
import {
  drizzlePayoutHeadLoader,
  drizzlePayoutProofFrozen,
  PayoutDocumentOwnerPolicy,
} from './payout-owner.policy';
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
let scope: TxScope;
let idpOrgId = '';
let bankId = '';
let expenseId = '';
let exemptTaxId = '';
let departmentId = '';
let costCenterId = '';
let approvals: ApprovalsService;
let paymentRequestsService: PaymentRequestsService;
const ledger = new LedgerService();
const users = {
  procurement: '',
  accountant: '',
  finance: '',
  finance2: '',
  management: '',
  founder: '',
};
const roleMembers = new Map<string, Partial<Record<RoleKey, string[]>>>();
const current: { userId: string; role: RoleKey; grants?: Map<Permission, Scope> | undefined } = {
  userId: '',
  role: 'finance',
};
let orderSequence = 0;
let vendorSequence = 0;
let billSequence = 0;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const as = (userId: string, role: RoleKey) => {
  current.userId = userId;
  current.role = role;
};
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: current.grants ?? grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'advance-test' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const decision = can(principalNow(), action, ref);
    if (!decision.allowed)
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: decision.reason,
      });
  },
};
const directory = {
  userIdsWithRole: (askedScope: TxScope, role: RoleKey) =>
    Promise.resolve(roleMembers.get(askedScope.tenantId)?.[role] ?? []),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};
const notifyMethods = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
const exec = (s: TxScope, query: ReturnType<typeof sql>) =>
  withTx(db, s, systemActor('test'), (tx) => tx.execute(query));
const read = <T>(fn: (tx: DbTransaction) => Promise<T>, s: TxScope = scope) =>
  withTx(db, s, systemActor('test'), fn);

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 10 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
  bankId = (
    await createCompanyBankAccount(appPool, { ...scope, name: 'Advance Operating', last4: 'AD01' })
  ).id;
  expenseId = (await createExpenseAccount(appPool, scope)).id;
  departmentId = (await createDepartment(appPool, scope)).departmentId;
  costCenterId = (await createCostCenter(appPool, scope)).costCenterId;
  const tax = await exec(
    scope,
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scope.tenantId}, 'F13-EXEMPT', 'F13 Exempt', 'exempt', 0, false, '2020-01-01') RETURNING id`,
  );
  exemptTaxId = (tax.rows[0] as { id: string }).id;

  const staff = async (role: RoleKey) =>
    (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: [role] })).userId;
  users.procurement = await staff('procurement');
  users.accountant = await staff('accountant');
  users.finance = await staff('finance');
  users.finance2 = await staff('finance');
  users.management = await staff('management');
  users.founder = await staff('founder');
  roleMembers.set(scope.tenantId, {
    procurement: [users.procurement],
    accountant: [users.accountant],
    finance: [users.finance, users.finance2],
    management: [users.management],
    founder: [users.founder],
  });

  const audit = new AuditService(db);
  as(users.founder, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  await admin.createWorkflow({
    key: PAYMENT_REQUEST_DOCUMENT_TYPE,
    name: 'Payment request',
    spec: PAYMENT_REQUEST_WORKFLOW_SPEC,
  });
  await publisher.publish(PAYMENT_REQUEST_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

  approvals = new ApprovalsService(db, audit, notifyMethods, directory, caller, () => now);
  approvals.registerSubject(new PaymentRequestSubject(audit, () => now));
  const vendorBank = new VendorBankService(
    db,
    authz as unknown as AuthzService,
    caller,
    {} as never,
    {} as never,
    audit,
  );
  paymentRequestsService = new PaymentRequestsService(
    db,
    approvals,
    audit,
    vendorBank,
    caller,
    () => now,
    ledger,
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

interface Vendor {
  id: string;
  bankAccountId: string;
}
interface Order {
  id: string;
  vendorId: string;
  number: string;
  currency: 'NPR' | 'USD';
  approvedTotal: string;
  advancePercent: string;
  status: string;
}
interface Bill {
  id: string;
  openItemId: string;
  number: string;
  payable: string;
}
interface Request {
  id: string;
  approvalRequestId: string | null;
  lines: { id: string; openItemId: string; amount: string }[];
}

async function vendor(): Promise<Vendor> {
  const { partyId } = await createParty(appPool, {
    tenantId: scope.tenantId,
    kind: 'vendor',
    organizationId: scope.organizationId,
  });
  const suffix = ++vendorSequence;
  await exec(
    scope,
    sql`INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
        VALUES (${partyId}, ${scope.tenantId}, ${`F13 Vendor ${suffix}`}, ${String(650_000_000 + suffix)},
                'approved', ${users.procurement}, ${users.management})`,
  );
  await exec(
    scope,
    sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${partyId}, true)`,
  );
  const evidence = await exec(
    scope,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'vendor_bill_intake', ${partyId}) RETURNING id`,
  );
  const evidenceId = (evidence.rows[0] as { id: string }).id;
  const bank = await exec(
    scope,
    sql`INSERT INTO app.vendor_bank_accounts (tenant_id, vendor_id, bank_name, account_name, account_number_enc,
          account_fingerprint, last4, status, proposed_by, proposed_via)
        VALUES (${scope.tenantId}, ${partyId}, 'Advance Bank', ${`F13 Vendor ${suffix}`}, decode('00', 'hex'),
                ${`f13-${randomUUID()}`}, '4321', 'proposed', ${users.procurement}, 'staff') RETURNING id`,
  );
  const bankAccountId = (bank.rows[0] as { id: string }).id;
  await exec(
    scope,
    sql`UPDATE app.vendor_bank_accounts
        SET status = 'active', verified_by = ${users.finance2}, callback_evidence_document_id = ${evidenceId}
        WHERE id = ${bankAccountId}`,
  );
  return { id: partyId, bankAccountId };
}

async function order(
  v: Vendor,
  options: {
    status?: string;
    currency?: 'NPR' | 'USD';
    approvedTotal?: string;
    advancePercent?: string;
    fxRate?: string;
  } = {},
): Promise<Order> {
  const status = options.status ?? 'issued';
  const currency = options.currency ?? 'NPR';
  const approvedTotal = options.approvedTotal ?? '100000.00';
  const advancePercent = options.advancePercent ?? '20.0000';
  const fxRate = options.fxRate ?? (currency === 'NPR' ? '1' : '7');
  const seq = ++orderSequence;
  const requestId = randomUUID();
  await exec(
    scope,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
          requester_user_id, cost_center_id, justification, required_by, budget_code, currency, status, fx_rate,
          estimated_total, estimated_total_npr, number)
        VALUES (${requestId}, ${scope.tenantId}, ${scope.organizationId}, 'goods', ${departmentId},
          ${users.procurement}, ${costCenterId}, 'F13 advance test order', '2026-12-01', ${`F13-${seq}`},
          ${currency}, 'approved', ${fxRate}, ${approvedTotal},
          (${approvedTotal}::numeric * ${fxRate}::numeric), ${`PR-F13-${seq}`})`,
  );
  const id = randomUUID();
  const number = `PO-F13-${seq}`;
  await exec(
    scope,
    sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
          purchase_request_id, vendor_id, currency, status, payment_terms_days, advance_percent, approved_total,
          fx_rate, fx_source, fx_date, approved_total_npr, approved_band, current_version, issued_at, issued_by,
          created_by)
        VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${number}, ${920000 + seq}, '2082/83',
          ${requestId}, ${v.id}, ${currency}, ${status}, 30, ${advancePercent}, ${approvedTotal}, ${fxRate},
          ${currency === 'NPR' ? null : 'test'}, ${currency === 'NPR' ? null : '2026-11-09'},
          (${approvedTotal}::numeric * ${fxRate}::numeric), 'base', ${status === 'draft' ? 0 : 1},
          ${status === 'draft' ? null : now}, ${status === 'draft' ? null : users.procurement}, ${users.procurement})`,
  );
  return { id, vendorId: v.id, number, currency, approvedTotal, advancePercent, status };
}

function requestsAs(userId: string, role: RoleKey): PaymentRequestsService {
  as(userId, role);
  return paymentRequestsService;
}

function payoutAs(userId: string, role: RoleKey): PayoutsService {
  as(userId, role);
  const audit = new AuditService(db);
  const notify = new NotifyService(db, {} as CoreConfig, directory, {
    add: () => Promise.resolve(),
  } as never);
  const documents = new DocumentsService(
    db,
    {} as never,
    {} as never,
    {} as never,
    authz as unknown as AuthzService,
    audit,
  );
  documents.registerOwner(
    new PayoutDocumentOwnerPolicy(drizzlePayoutHeadLoader(db), drizzlePayoutProofFrozen(db)),
  );
  const service = new PayoutsService(
    db,
    audit,
    authz as unknown as AuthzService,
    caller,
    documents,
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

function billsAs(userId: string, role: RoleKey): VendorBillsService {
  as(userId, role);
  const audit = new AuditService(db);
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

async function approvedBill(
  v: Vendor,
  amount = '20000.00',
  currency: 'NPR' | 'USD' = 'NPR',
): Promise<Bill> {
  const evidence = await exec(
    scope,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'vendor_bill_intake', ${v.id}) RETURNING id`,
  );
  const documentId = (evidence.rows[0] as { id: string }).id;
  // Bill keying currently accepts NPR only. Shape a persisted foreign-currency bill directly for the mismatch
  // case, matching an imported/historic bill the apply path can encounter.
  const created = await billsAs(users.accountant, 'accountant').create(
    {
      vendorPartyId: v.id,
      kind: 'bill',
      vendorInvoiceNo: `F13-${++billSequence}`,
      invoiceDate: '2026-11-09',
      currency: 'NPR',
      documentId,
      lines: [{ accountId: expenseId, quantity: '1', unitPrice: amount, taxCodeId: exemptTaxId }],
    },
    randomUUID(),
  );
  const number = `BILL-F13-${billSequence}`;
  await exec(
    scope,
    currency === 'NPR'
      ? sql`UPDATE app.vendor_bills SET status = 'approved', number = ${number} WHERE id = ${created.id}`
      : sql`UPDATE app.vendor_bills
            SET status = 'approved', number = ${number}, currency = ${currency}, fx_rate = 7,
                fx_source = 'test', fx_date = '2026-11-09', payable_total_npr = payable_total * 7
            WHERE id = ${created.id}`,
  );
  const rate = currency === 'NPR' ? '1' : '7';
  const { item } = await withTx(db, scope, systemActor('test'), (tx) =>
    ledger.openItem(tx, scope, systemActor('test'), {
      side: 'payable',
      direction: 'credit',
      partyId: v.id,
      sourceType: 'vendor_bill',
      sourceId: created.id,
      currency,
      amount,
      amountNpr: (Number(amount) * Number(rate)).toFixed(2),
      fxRate: rate,
      ...(currency === 'NPR' ? {} : { fxSource: 'test', fxDate: '2026-11-09' }),
      accountingDate: '2026-11-09',
      documentDate: '2026-11-09',
    }),
  );
  return { id: created.id, openItemId: item.id, number, payable: amount };
}

async function createAdvance(v: Vendor, po: Order, amount: string): Promise<Request> {
  as(users.finance, 'finance');
  const created = await paymentRequestsService.create(
    {
      vendorPartyId: v.id,
      paymentType: 'advance',
      purchaseOrderId: po.id,
      currency: po.currency as 'NPR' | 'USD',
      fromBankAccountId: bankId,
      allocations: [],
      advanceAmount: amount,
    },
    randomUUID(),
  );
  return { id: created.id, approvalRequestId: created.approvalRequestId, lines: created.lines };
}

async function approvalVersion(id: string): Promise<number> {
  return read(async (tx) => {
    const [row] = await tx
      .select({ version: approvalRequests.version })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, id));
    return row!.version;
  });
}

async function decideApproval(id: string, action: 'approve' | 'reject' = 'approve'): Promise<void> {
  as(users.finance2, 'finance');
  const [request] = await read((tx) =>
    tx
      .select({
        tenantId: approvalRequests.tenantId,
        organizationId: approvalRequests.organizationId,
      })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.id, id),
          eq(approvalRequests.tenantId, scope.tenantId),
          eq(approvalRequests.organizationId, scope.organizationId),
        ),
      ),
  );
  expect(request).toBeDefined();
  await approvals.act(
    id,
    {
      action,
      expectedVersion: await approvalVersion(id),
      ...(action === 'reject' ? { comment: 'Advance not approved' } : {}),
    },
    randomUUID(),
  );
}

async function submittedAdvance(v: Vendor, po: Order, amount: string): Promise<Request> {
  const created = await createAdvance(v, po, amount);
  as(users.finance, 'finance');
  const submitted = await paymentRequestsService.submit(created.id, randomUUID());
  return { id: created.id, approvalRequestId: submitted.approvalRequestId, lines: submitted.lines };
}

async function approvedAdvance(v: Vendor, po: Order, amount: string): Promise<Request> {
  const submitted = await submittedAdvance(v, po, amount);
  await decideApproval(submitted.approvalRequestId!);
  return submitted;
}

async function settlementRequest(v: Vendor, bill: Bill, amount = bill.payable): Promise<Request> {
  as(users.finance, 'finance');
  const draft = await paymentRequestsService.create(
    {
      vendorPartyId: v.id,
      paymentType: 'settlement',
      currency: 'NPR',
      fromBankAccountId: bankId,
      allocations: [{ openItemId: bill.openItemId, amount }],
    },
    randomUUID(),
  );
  const pending = await paymentRequestsService.submit(draft.id, randomUUID());
  await decideApproval(pending.approvalRequestId!);
  return { id: draft.id, approvalRequestId: pending.approvalRequestId, lines: draft.lines };
}

async function proof(requestId: string): Promise<string> {
  const doc = await exec(
    scope,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'payout', ${requestId}) RETURNING id`,
  );
  const documentId = (doc.rows[0] as { id: string }).id;
  await exec(
    scope,
    sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
          declared_mime, size_bytes, storage_key, status)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${documentId}, 1, 'advance-slip.pdf',
          'application/pdf', 1024, ${`${scope.tenantId}/${randomUUID()}`}, 'clean')`,
  );
  return documentId;
}

const advanceService = () =>
  new PayoutAdvanceService(
    db,
    new AuditService(db),
    { current: () => caller.current() } as PayoutAdvanceCaller,
    ledger,
    () => now,
  );

function recordBody(
  requestId: string,
  amount: string,
  sourceKind: 'advance' | 'payment_request_line',
  lineId?: string,
): RecordPayoutBody {
  return {
    paymentRequestId: requestId,
    method: 'bank_transfer',
    paidOn: PAID_ON,
    lines: [
      {
        sourceKind,
        ...(lineId === undefined ? {} : { paymentRequestLineId: lineId }),
        amount,
      },
    ],
  };
}

async function payAdvance(requestId: string, amount: string) {
  const service = payoutAs(users.finance, 'finance');
  const recorded = await service.record(
    {
      ...recordBody(requestId, amount, 'advance'),
      proofDocumentIds: [await proof(requestId)],
    },
    randomUUID(),
  );
  const confirmed = await payoutAs(users.finance2, 'finance').confirmCommand(
    recorded.id,
    { expectedVersion: recorded.version },
    randomUUID(),
  );
  return { recorded, confirmed };
}

async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}
const codeOf = (error: HttpException) => (error.getResponse() as { code?: string }).code;

async function requestStatus(id: string) {
  return read(async (tx) => {
    const [row] = await tx
      .select({ status: paymentRequests.status })
      .from(paymentRequests)
      .where(eq(paymentRequests.id, id));
    return row!.status;
  });
}
async function openAmount(id: string): Promise<string | undefined> {
  return read(async (tx) => (await ledger.openAmounts(tx, scope, [id])).get(id));
}
async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    'SELECT action FROM audit.audit_events WHERE entity_id = $1',
    [entityId],
  );
  return rows.map((row) => row.action);
}

describe('advance requests', () => {
  it('I1 an advance request within the order share is created as a draft with no lines', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await createAdvance(v, po, '15000.00');
    expect(request).toMatchObject({ approvalRequestId: null, lines: [] });
    const [row] = await read((tx) =>
      tx.select().from(paymentRequests).where(eq(paymentRequests.id, request.id)),
    );
    expect(row).toMatchObject({
      paymentType: 'advance',
      purchaseOrderId: po.id,
      totalAmount: '15000.00',
      status: 'draft',
    });
    expect(
      await read((tx) =>
        tx
          .select()
          .from(paymentRequestLines)
          .where(eq(paymentRequestLines.paymentRequestId, request.id)),
      ),
    ).toHaveLength(0);
  });

  it('I2 an advance above the remaining order share is refused', async () => {
    const v = await vendor();
    const po = await order(v);
    const first = await submittedAdvance(v, po, '15000.00');
    const refused = await httpErrorOf(createAdvance(v, po, '5000.01'));
    expect(refused.getStatus()).toBe(409);
    expect(codeOf(refused)).toBe('ADVANCE_EXCEEDS_ORDER_PERCENT');
    expect(first.approvalRequestId).not.toBeNull();
  });

  it('I3 a closed order cannot take an advance', async () => {
    const v = await vendor();
    const po = await order(v, { status: 'closed' });
    const refused = await httpErrorOf(createAdvance(v, po, '100.00'));
    expect(refused.getStatus()).toBe(409);
    expect(codeOf(refused)).toBe('ADVANCE_ORDER_REQUIRED');
  });

  it('I4 submit checks the order share again', async () => {
    const v = await vendor();
    const po = await order(v);
    const first = await createAdvance(v, po, '15000.00');
    const second = await createAdvance(v, po, '15000.00');
    as(users.finance, 'finance');
    await paymentRequestsService.submit(first.id, randomUUID());
    const refused = await httpErrorOf(paymentRequestsService.submit(second.id, randomUUID()));
    expect(codeOf(refused)).toBe('ADVANCE_EXCEEDS_ORDER_PERCENT');
    expect(await requestStatus(second.id)).toBe('draft');
  });

  it('I5 a rejected advance frees the order share', async () => {
    const v = await vendor();
    const po = await order(v);
    const second = await createAdvance(v, po, '15000.00');
    const first = await submittedAdvance(v, po, '15000.00');
    await decideApproval(first.approvalRequestId!, 'reject');
    as(users.finance, 'finance');
    const submitted = await paymentRequestsService.submit(second.id, randomUUID());
    expect(submitted.status).toBe('pending_approval');
  });

  it('I6 the approval gets the advance facts and management step', async () => {
    const v = await vendor();
    const po = await order(v, { approvedTotal: '150000.00', advancePercent: '100.0000' });
    const request = await submittedAdvance(v, po, '150000.00');
    const [approval] = await read((tx) =>
      tx.select().from(approvalRequests).where(eq(approvalRequests.id, request.approvalRequestId!)),
    );
    expect(approval!.facts).toMatchObject({ amountNpr: '150000.00', allPoMatched: false });
    const steps = await read((tx) =>
      tx
        .select({ roleKey: approvalSteps.roleKey })
        .from(approvalSteps)
        .where(eq(approvalSteps.requestId, request.approvalRequestId!)),
    );
    expect(steps.map((step) => step.roleKey)).toContain('management');
  });
});

describe('advance payouts', () => {
  it('I7 an approved advance is recorded with one advance line and the Advance label', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const service = payoutAs(users.finance, 'finance');
    const recorded = await service.record(
      {
        ...recordBody(request.id, '15000.00', 'advance'),
        proofDocumentIds: [await proof(request.id)],
      },
      randomUUID(),
    );
    expect(recorded).toMatchObject({
      status: 'recorded',
      lines: [{ sourceKind: 'advance', label: 'Advance' }],
    });
    expect(recorded.lines[0]).toMatchObject({ paymentRequestLineId: null, openItemId: null });
  });

  it('I8 confirming an advance opens a debit item and allocates nothing', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const { confirmed } = await payAdvance(request.id, '15000.00');
    const [item] = await read((tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          and(eq(openItems.sourceType, 'vendor_payment'), eq(openItems.sourceId, confirmed.id)),
        ),
    );
    expect(item).toMatchObject({
      side: 'payable',
      direction: 'debit',
      vendorPartyId: v.id,
      amount: '15000.00',
      currency: 'NPR',
    });
    expect(await openAmount(item!.id)).toBe('15000.00');
    expect(
      await read((tx) =>
        tx.select().from(openItemAllocations).where(eq(openItemAllocations.debitItemId, item!.id)),
      ),
    ).toHaveLength(0);
    const [event] = await read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.sourceType, 'vendor_payment'),
            eq(postingEvents.sourceId, confirmed.id),
          ),
        ),
    );
    expect(event).toMatchObject({ event: 'vendor_payment_made', payload: { allocations: [] } });
    expect(await requestStatus(request.id)).toBe('paid');
  });

  it('I9 a part-paid advance request accepts the rest later', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    await payAdvance(request.id, '10000.00');
    expect(await requestStatus(request.id)).toBe('partially_paid');
    await payAdvance(request.id, '5000.00');
    expect(await requestStatus(request.id)).toBe('paid');
  });
});

describe('vendor advances', () => {
  it('I10 the advance list shows the open advance with its order', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const { confirmed } = await payAdvance(request.id, '15000.00');
    const service = advanceService();
    const listed = await service.list({ vendorId: v.id, limit: 100, offset: 0 });
    expect(listed.total).toBe(1);
    expect(listed.rows[0]).toMatchObject({
      payoutId: confirmed.id,
      purchaseOrderNumber: po.number,
      outstanding: '15000.00',
    });
    expect(listed.rows[0]!.payoutNumber).toMatch(/^PV-/);
  });

  it('I11 an advance is set against a later bill', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const { confirmed } = await payAdvance(request.id, '15000.00');
    const [advanceItem] = await read((tx) =>
      tx
        .select({ id: openItems.id })
        .from(openItems)
        .where(
          and(eq(openItems.sourceType, 'vendor_payment'), eq(openItems.sourceId, confirmed.id)),
        ),
    );
    const bill = await approvedBill(v);
    const applied = await advanceService().apply(
      advanceItem!.id,
      { billOpenItemId: bill.openItemId, amount: '15000.00' },
      randomUUID(),
    );
    expect(applied.outstanding).toBe('0.00');
    expect(await openAmount(advanceItem!.id)).toBe('0.00');
    expect(await openAmount(bill.openItemId)).toBe('5000.00');
    const [billRow] = await read((tx) =>
      tx.select().from(vendorBills).where(eq(vendorBills.id, bill.id)),
    );
    expect(billRow!.status).toBe('partially_paid');
    const allocations = await read((tx) =>
      tx
        .select()
        .from(openItemAllocations)
        .where(
          and(
            eq(openItemAllocations.debitItemId, advanceItem!.id),
            eq(openItemAllocations.creditItemId, bill.openItemId),
          ),
        ),
    );
    expect(allocations).toHaveLength(1);
    expect(allocations[0]).toMatchObject({ amount: '15000.00' });
    const events = await read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.sourceType, 'allocation'),
            eq(postingEvents.sourceId, allocations[0]!.id),
          ),
        ),
    );
    expect(events).toHaveLength(1);
    expect(await auditActions(advanceItem!.id)).toContain('payables.vendor_advance.applied');
  });

  it('I12 applying more than the advance has left is refused', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const { confirmed } = await payAdvance(request.id, '15000.00');
    const [advanceItem] = await read((tx) =>
      tx.select({ id: openItems.id }).from(openItems).where(eq(openItems.sourceId, confirmed.id)),
    );
    const bill = await approvedBill(v);
    const refused = await httpErrorOf(
      advanceService().apply(
        advanceItem!.id,
        { billOpenItemId: bill.openItemId, amount: '15000.01' },
        randomUUID(),
      ),
    );
    expect(refused.getStatus()).toBe(409);
    expect(codeOf(refused)).toBe('ADVANCE_OVER_ALLOCATION');
    expect(await openAmount(advanceItem!.id)).toBe('15000.00');
  });

  it('I13 applying to a bill in another currency is refused', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const { confirmed } = await payAdvance(request.id, '15000.00');
    const [advanceItem] = await read((tx) =>
      tx.select({ id: openItems.id }).from(openItems).where(eq(openItems.sourceId, confirmed.id)),
    );
    const bill = await approvedBill(v, '20000.00', 'USD');
    const refused = await httpErrorOf(
      advanceService().apply(
        advanceItem!.id,
        { billOpenItemId: bill.openItemId, amount: '100.00' },
        randomUUID(),
      ),
    );
    expect(refused.getStatus()).toBe(409);
    expect(codeOf(refused)).toBe('ADVANCE_CURRENCY_MISMATCH');
  });

  it('I14 applying more than the bill has free after claims is refused', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const { confirmed } = await payAdvance(request.id, '15000.00');
    const [advanceItem] = await read((tx) =>
      tx.select({ id: openItems.id }).from(openItems).where(eq(openItems.sourceId, confirmed.id)),
    );
    const bill = await approvedBill(v);
    await settlementRequest(v, bill, '10000.00');
    const refused = await httpErrorOf(
      advanceService().apply(
        advanceItem!.id,
        { billOpenItemId: bill.openItemId, amount: '12000.00' },
        randomUUID(),
      ),
    );
    expect(refused.getStatus()).toBe(409);
    expect(codeOf(refused)).toBe('ADVANCE_OVER_ALLOCATION');
  });

  it('I15 apply refuses another vendor bill, a non-advance item and a voided bill', async () => {
    const v = await vendor();
    const other = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const { confirmed } = await payAdvance(request.id, '15000.00');
    const [advanceItem] = await read((tx) =>
      tx.select({ id: openItems.id }).from(openItems).where(eq(openItems.sourceId, confirmed.id)),
    );
    const foreignBill = await approvedBill(other);
    const foreign = await httpErrorOf(
      advanceService().apply(
        advanceItem!.id,
        { billOpenItemId: foreignBill.openItemId, amount: '100.00' },
        randomUUID(),
      ),
    );
    expect(foreign.getStatus()).toBe(404);
    expect(codeOf(foreign)).toBe('not_found');

    const ownBill = await approvedBill(v);
    const nonAdvance = await httpErrorOf(
      advanceService().apply(
        ownBill.openItemId,
        { billOpenItemId: ownBill.openItemId, amount: '100.00' },
        randomUUID(),
      ),
    );
    expect(nonAdvance.getStatus()).toBe(404);
    expect(codeOf(nonAdvance)).toBe('not_found');

    await exec(
      scope,
      sql`UPDATE app.vendor_bills
          SET status = 'voided', voided_by = ${users.accountant}, voided_at = now(),
              void_reason = 'Voided for advance allocation test'
          WHERE id = ${ownBill.id}`,
    );
    const voided = await httpErrorOf(
      advanceService().apply(
        advanceItem!.id,
        { billOpenItemId: ownBill.openItemId, amount: '100.00' },
        randomUUID(),
      ),
    );
    expect(voided.getStatus()).toBe(422);
    expect(codeOf(voided)).toBe('BILL_NOT_PAYABLE');
  });

  it('I16 apply replays with the same key', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const { confirmed } = await payAdvance(request.id, '15000.00');
    const [advanceItem] = await read((tx) =>
      tx.select({ id: openItems.id }).from(openItems).where(eq(openItems.sourceId, confirmed.id)),
    );
    const bill = await approvedBill(v);
    const key = randomUUID();
    const body = { billOpenItemId: bill.openItemId, amount: '5000.00' };
    const service = advanceService();
    const first = await service.apply(advanceItem!.id, body, key);
    const replayed = await service.apply(advanceItem!.id, body, key);
    expect(replayed).toEqual(first);
    const allocations = await read((tx) =>
      tx
        .select()
        .from(openItemAllocations)
        .where(
          and(
            eq(openItemAllocations.debitItemId, advanceItem!.id),
            eq(openItemAllocations.creditItemId, bill.openItemId),
          ),
        ),
    );
    expect(allocations).toHaveLength(1);
  });

  it('I17 reversing an advance payout reverses its applications and reopens the bill', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const { confirmed } = await payAdvance(request.id, '15000.00');
    const [advanceItem] = await read((tx) =>
      tx.select({ id: openItems.id }).from(openItems).where(eq(openItems.sourceId, confirmed.id)),
    );
    const bill = await approvedBill(v);
    await advanceService().apply(
      advanceItem!.id,
      { billOpenItemId: bill.openItemId, amount: '15000.00' },
      randomUUID(),
    );
    const reversed = await payoutAs(users.finance2, 'finance').reverseCommand(
      confirmed.id,
      { expectedVersion: confirmed.version, reason: 'Vendor returned the funds' },
      randomUUID(),
    );
    expect(reversed.status).toBe('reversed');
    expect(await openAmount(advanceItem!.id)).toBe('0.00');
    expect(await openAmount(bill.openItemId)).toBe('20000.00');
    const [billRow] = await read((tx) =>
      tx.select().from(vendorBills).where(eq(vendorBills.id, bill.id)),
    );
    expect(billRow!.status).toBe('approved');
    const reversal = await read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.sourceType, 'vendor_payment'),
            eq(postingEvents.sourceId, confirmed.id),
            eq(postingEvents.event, 'finance.vendor_payment.reversed'),
          ),
        ),
    );
    expect(reversal).toHaveLength(1);
  });

  it('I18 a settlement refuses an advance line and an advance refuses a bill line', async () => {
    const v = await vendor();
    const po = await order(v);
    const bill = await approvedBill(v);
    const settlement = await settlementRequest(v, bill);
    const settlementRefused = await httpErrorOf(
      payoutAs(users.finance, 'finance').record(
        {
          ...recordBody(settlement.id, '100.00', 'advance'),
          proofDocumentIds: [await proof(settlement.id)],
        },
        randomUUID(),
      ),
    );
    expect(settlementRefused.getStatus()).toBe(422);
    expect(codeOf(settlementRefused)).toBe('PAYOUT_LINES_INVALID');

    const advance = await approvedAdvance(v, po, '15000.00');
    const advanceRefused = await httpErrorOf(
      payoutAs(users.finance, 'finance').record(
        {
          ...recordBody(advance.id, '100.00', 'payment_request_line', randomUUID()),
          proofDocumentIds: [await proof(advance.id)],
        },
        randomUUID(),
      ),
    );
    expect(advanceRefused.getStatus()).toBe(422);
    expect(codeOf(advanceRefused)).toBe('PAYOUT_LINES_INVALID');
  });

  it('I19 an advance payout cannot pay more than the request has left', async () => {
    const v = await vendor();
    const po = await order(v);
    const request = await approvedAdvance(v, po, '15000.00');
    const service = payoutAs(users.finance, 'finance');
    await service.record(
      {
        ...recordBody(request.id, '10000.00', 'advance'),
        proofDocumentIds: [await proof(request.id)],
      },
      randomUUID(),
    );
    const refused = await httpErrorOf(
      service.record(
        {
          ...recordBody(request.id, '6000.00', 'advance'),
          proofDocumentIds: [await proof(request.id)],
        },
        randomUUID(),
      ),
    );
    expect(refused.getStatus()).toBe(409);
    expect(codeOf(refused)).toBe('PAYOUT_EXCEEDS_REQUEST');
  });

  it('I20 the order list shows what is left, hides zero-share orders and refuses a caller without list access', async () => {
    const v = await vendor();
    const po = await order(v);
    const zero = await order(v, { advancePercent: '0.0000' });
    const request = await submittedAdvance(v, po, '15000.00');
    expect(request.approvalRequestId).not.toBeNull();
    const service = advanceService();
    const listed = await service.orders({ vendorId: v.id });
    expect(listed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: po.id, advanceLimit: '20000.00', advanceLeft: '5000.00' }),
      ]),
    );
    expect(listed.some((item) => item.id === zero.id)).toBe(false);
    as(users.accountant, 'accountant');
    current.grants = new Map();
    expect(() => service.list({ limit: 100, offset: 0 })).toThrow(ForbiddenException);
    current.grants = undefined;
  });
});
