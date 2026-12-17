// Integration tests of payment batches and bank files (P7 unit F14, tests I1 to I23) on a real Postgres
// (Testcontainers, needs Docker).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payouts/batches/payout-batches.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RecordPayoutBody,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { moneyToString, parseDecimal, roundMoney } from '@bos/money-rules';
import {
  createCompanyBankAccount,
  createDepartment,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  documentVersions,
  documents,
  payoutBatches,
  payouts,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import { principal, type Principal } from '../../../platform/authz/principal';
import type { CoreConfig } from '../../../platform/config/config';
import { tenantScopedPool, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { ApprovalsService } from '../../approvals/requests.service';
import { CompanyAccountsLookup } from '../../company-accounts/company-accounts.lookup';
import { LedgerService } from '../../ledger/ledger.service';
import { VendorBillsService } from '../../payables/bills/vendor-bills.service';
import {
  PayoutDocumentOwnerPolicy,
  drizzlePayoutHeadLoader,
  drizzlePayoutProofFrozen,
} from '../payout-owner.policy';
import { PayoutReadService } from '../payout-read.service';
import { PayoutsCaller } from '../payouts.caller';
import { PayoutsService } from '../payouts.service';
import { VendorPayeeHandler } from '../vendor-payee.handler';
import {
  PayoutBatchDocumentOwnerPolicy,
  drizzlePayoutBatchHeadLoader,
} from './payout-batch-owner.policy';
import { PayoutBatchesService } from './payout-batches.service';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const now = new Date('2026-11-09T04:00:00Z');
const PAID_ON = '2026-11-20';

class MemoryStore implements LinkStore {
  private readonly keys = new Set<string>();
  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let storageRoot: string;
let storage: DiskStorageAdapter;
const ledger = new LedgerService();

interface World {
  scope: TxScope;
  idpOrgId: string;
  bank: string;
  bank2: string;
  bankUsd: string;
  expense: string;
  exempt: string;
}

let A: World;
let F: World;

const U = {
  acct: '',
  acct2: '',
  fin: '',
  fin2: '',
  founder: '',
  proc: '',
  mgmt: '',
  req: '',
  sales: '',
};
const FU = { founder: '', acct: '' };
const roleMembers = new Map<string, Partial<Record<RoleKey, string[]>>>();

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

function principalFor(scope: TxScope, userId: string, role: RoleKey): Principal {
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
    grants: grantsOf(role),
  };
}

function inRequest<T>(
  scope: TxScope,
  userId: string,
  role: RoleKey,
  fn: () => Promise<T>,
): Promise<T> {
  const p = principalFor(scope, userId, role);
  return runWithRequestStore('it-payout-batches', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

const authz = {
  assert(action: Permission, ref?: Parameters<typeof can>[2]): void {
    const d = can(principal(), action, ref);
    if (!d.allowed) {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
    }
  },
};

const directory = {
  userIdsWithRole: (scope: TxScope, role: RoleKey) =>
    Promise.resolve(roleMembers.get(scope.tenantId)?.[role] ?? []),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

function makeServices() {
  const audit = new AuditService(db);
  const caller = new PayoutsCaller();
  const notify = new NotifyService(db, {} as CoreConfig, directory, {
    add: () => Promise.resolve(),
  } as never);
  const documentsService = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
    { add: () => Promise.resolve() } as unknown as Queue,
    authz,
    audit,
  );
  documentsService.registerOwner(
    new PayoutDocumentOwnerPolicy(drizzlePayoutHeadLoader(db), drizzlePayoutProofFrozen(db)),
  );
  documentsService.registerOwner(
    new PayoutBatchDocumentOwnerPolicy(drizzlePayoutBatchHeadLoader(db)),
  );
  const numbering = new NumberingService();
  const payoutRead = new PayoutReadService(db);
  const payoutsService = new PayoutsService(
    db,
    audit,
    authz as unknown as AuthzService,
    caller,
    documentsService,
    new EventsService(),
    ledger,
    new MoneyService(db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
    notify,
    numbering,
    payoutRead,
  );
  payoutsService.registerPayeeHandler(new VendorPayeeHandler(ledger));
  const batchesService = new PayoutBatchesService(
    db,
    audit,
    caller,
    new CompanyAccountsLookup(),
    documentsService,
    ledger,
    notify,
    numbering,
    payoutsService,
    payoutRead,
    undefined,
    () => now,
  );
  return { batchesService, payoutsService, documentsService };
}

function asUser<T>(
  userId: string,
  role: RoleKey,
  fn: (
    batches: PayoutBatchesService,
    payoutsSvc: PayoutsService,
    docs: DocumentsService,
  ) => Promise<T>,
  w: World = A,
): Promise<T> {
  const { batchesService, payoutsService, documentsService } = makeServices();
  return inRequest(w.scope, userId, role, () =>
    fn(batchesService, payoutsService, documentsService),
  );
}

function billsAs(userId: string, role: RoleKey, w: World = A): VendorBillsService {
  const p = principalFor(w.scope, userId, role);
  const caller = {
    current: () => ({
      scope: w.scope,
      actor: { kind: 'user' as const, id: userId, correlationId: 'test-corr' },
      principal: p,
    }),
  };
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
  const bank2 = (
    await createCompanyBankAccount(appPool, { ...scope, name: 'Reserve', last4: 'OPA2' })
  ).id;
  const bankUsd = (
    await createCompanyBankAccount(appPool, {
      ...scope,
      name: 'USD Account',
      last4: 'USD1',
      currency: 'USD',
    })
  ).id;
  const expense = (await createExpenseAccount(appPool, scope)).id;
  const { rows } = await exec(
    scope,
    sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${scope.tenantId}, 'EXEMPT', 'Exempt', 'exempt', 0, false, '2020-01-01') RETURNING id`,
  );
  const exempt = (rows[0] as { id: string }).id;
  return { scope, idpOrgId: tenant.idpOrgId, bank, bank2, bankUsd, expense, exempt };
}

const staffIn = async (w: World, roleKey: RoleKey) =>
  (await createStaffUser(appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: [roleKey] }))
    .userId;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 10 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: tenantScopedPool(appPool) });
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-payout-batches-'));
  storage = new DiskStorageAdapter(storageRoot);

  A = await newWorld();
  U.acct = await staffIn(A, 'accountant');
  U.acct2 = await staffIn(A, 'accountant');
  U.fin = await staffIn(A, 'finance');
  U.fin2 = await staffIn(A, 'finance');
  U.founder = await staffIn(A, 'founder');
  U.proc = await staffIn(A, 'procurement');
  U.mgmt = await staffIn(A, 'management');
  U.req = await staffIn(A, 'operations_officer');
  U.sales = await staffIn(A, 'sales');
  await createDepartment(appPool, A.scope);
  roleMembers.set(A.scope.tenantId, {
    finance: [U.fin, U.fin2],
    accountant: [U.acct, U.acct2],
    founder: [U.founder],
  });

  F = await newWorld();
  FU.founder = await staffIn(F, 'founder');
  FU.acct = await staffIn(F, 'accountant');
  roleMembers.set(F.scope.tenantId, { founder: [FU.founder], accountant: [FU.acct] });
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

async function settledWithin(
  ms: number,
  promises: readonly Promise<unknown>[],
): Promise<PromiseSettledResult<unknown>[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`not settled within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([Promise.allSettled(promises), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const bodyOf = (e: HttpException) =>
  e.getResponse() as {
    code?: string;
    reason?: string;
    message?: string;
    details?: Record<string, unknown>;
  };

let panSeq = 0;
interface Vendor {
  vendorId: string;
  vendorBankId: string;
}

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
  await exec(
    w.scope,
    sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${partyId}, true)`,
  );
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
}

async function approvedBill(
  v: Vendor,
  w: World = A,
  amount = '1000.00',
  currency: 'NPR' | 'USD' = 'NPR',
): Promise<Bill> {
  const enterer = w === A ? U.acct : FU.acct;
  const fxRate = currency === 'NPR' ? '1' : '135';
  const fxSource = currency === 'NPR' ? null : 'NRB';
  const fxDate = currency === 'NPR' ? null : '2026-11-09';
  const amountNpr = moneyToString(roundMoney(parseDecimal(amount).times(fxRate)));
  const { rows } = await exec(
    w.scope,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, 'vendor_bill_intake', ${v.vendorId})
        RETURNING id`,
  );
  const bill = await inRequest(w.scope, enterer, 'accountant', () =>
    billsAs(enterer, 'accountant', w).create(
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
    ),
  );
  const number = `BILL-${randomUUID().slice(0, 8)}`;
  await exec(
    w.scope,
    sql`UPDATE app.vendor_bills SET status = 'approved', number = ${number}, currency = ${currency},
          fx_rate = ${fxRate}, fx_source = ${fxSource}, fx_date = ${fxDate}, payable_total_npr = ${amountNpr}
        WHERE id = ${bill.id}`,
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
        currency,
        amount,
        amountNpr,
        fxRate,
        fxSource,
        fxDate,
        accountingDate: '2026-11-09',
        documentDate: '2026-11-09',
      }),
  );
  return { billId: bill.id, openItemId: item.id, number };
}

interface Request {
  requestId: string;
  lineIds: string[];
}

async function requestFor(
  v: Vendor,
  allocations: { openItemId: string; amount: string }[],
  options: { w?: World; currency?: 'NPR' | 'USD'; bank?: string } = {},
): Promise<Request> {
  const w = options.w ?? A;
  const requester = w === A ? U.fin2 : FU.founder;
  const requestId = randomUUID();
  const total = allocations
    .reduce((sum, a) => sum + Math.round(Number(a.amount) * 100), 0)
    .toString();
  const seq = (panSeq += 1);
  await exec(
    w.scope,
    sql`INSERT INTO app.payment_requests (id, tenant_id, organization_id, vendor_id, payment_type, currency,
          total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by,
          number, number_seq, fiscal_year)
        VALUES (${requestId}, ${w.scope.tenantId}, ${w.scope.organizationId}, ${v.vendorId},
                'settlement', ${options.currency ?? 'NPR'}, ${total}::numeric / 100,
                ${options.bank ?? w.bank}, ${v.vendorBankId}, '4321',
                'approved', ${requester}, ${`PAY-${seq}`}, ${seq}, '2083/84')`,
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

async function payable(
  w: World = A,
  options: {
    currency?: 'NPR' | 'USD';
    bank?: string;
    amount?: string;
  } = {},
) {
  const amount = options.amount ?? '1000.00';
  const v = await vendor(w);
  const bill = await approvedBill(v, w, amount, options.currency ?? 'NPR');
  const req = await requestFor(v, [{ openItemId: bill.openItemId, amount }], {
    w,
    ...(options.currency !== undefined ? { currency: options.currency } : {}),
    ...(options.bank !== undefined ? { bank: options.bank } : {}),
  });
  return { v, bill, req };
}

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

async function recordPayout(
  userId: string,
  role: RoleKey,
  req: Request,
  amount: string,
  over: Partial<RecordPayoutBody> = {},
  w: World = A,
  proofStatus: 'clean' | 'quarantined' | null = 'clean',
) {
  const proofId = proofStatus === null ? null : await proof(req.requestId, proofStatus, w);
  return asUser(
    userId,
    role,
    (_b, payoutsSvc) =>
      payoutsSvc.record(
        recordBody(req, amount, {
          ...(proofId !== null ? { proofDocumentIds: [proofId] } : {}),
          ...over,
        }),
        randomUUID(),
      ),
    w,
  );
}

async function auditActions(entityId: string): Promise<{ action: string; meta: unknown }[]> {
  const { rows } = await ownerPool.query<{ action: string; meta: unknown }>(
    'SELECT action, meta FROM audit.audit_events WHERE entity_id = $1 ORDER BY seq',
    [entityId],
  );
  return rows;
}

const payoutRow = async (id: string, w: World = A) =>
  (await read((tx) => tx.select().from(payouts).where(eq(payouts.id, id)), w.scope))[0]!;

describe('payment batches: create (I1-I4)', () => {
  it('I1 an accountant creates a batch of two recorded bank transfers', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const p2 = await recordPayout(U.acct, 'accountant', req, '600.00');

    const batch = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id, p2.id] }, randomUUID()),
    );

    expect(batch.number).toMatch(/^PB-/);
    expect(batch.status).toBe('draft');
    expect(batch.totalAmount).toBe('1000.00');
    expect(batch.payoutCount).toBe(2);
    expect(batch.containsSalary).toBe(false);
    expect((await payoutRow(p1.id)).batchId).toBe(batch.id);
    expect((await payoutRow(p1.id)).version).toBe(p1.version + 1);
    expect((await payoutRow(p2.id)).batchId).toBe(batch.id);
    expect((await payoutRow(p2.id)).version).toBe(p2.version + 1);
    expect((await auditActions(batch.id)).map((a) => a.action)).toContain(
      'payables.payout_batch.created',
    );
  });

  it('I2 payouts that cannot go into a batch are named', async () => {
    const { req: r1 } = await payable();
    const { req: r2 } = await payable(A, { bank: A.bank2 });
    const confirmedP = await recordPayout(U.acct, 'accountant', r1, '200.00');
    await asUser(U.fin, 'finance', (_b, p) =>
      p.confirmCommand(confirmedP.id, { expectedVersion: confirmedP.version }, randomUUID()),
    );
    const cashP = await recordPayout(U.acct, 'accountant', r1, '200.00', { method: 'cash' });
    const otherBankP = await recordPayout(U.acct, 'accountant', r2, '200.00', {
      fromBankAccountId: A.bank2,
    });
    const inBatchP = await recordPayout(U.acct, 'accountant', r1, '200.00');
    await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [inBatchP.id] }, randomUUID()),
    );
    const goodP = await recordPayout(U.acct, 'accountant', r1, '200.00');

    const err = await httpErrorOf(
      asUser(U.acct, 'accountant', (batches) =>
        batches.create(
          {
            fromBankAccountId: A.bank,
            payoutIds: [confirmedP.id, cashP.id, otherBankP.id, inBatchP.id, goodP.id, goodP.id],
          },
          randomUUID(),
        ),
      ),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('BATCH_PAYOUT_NOT_ELIGIBLE');
    expect(bodyOf(err).details?.payoutIds).toBe(
      [confirmedP.id, cashP.id, otherBankP.id, inBatchP.id, goodP.id].join(','),
    );
    expect((await payoutRow(goodP.id)).batchId).toBeNull();
  });

  it('I3 payouts in two currencies are refused', async () => {
    const { req: nprReq } = await payable();
    const { req: usdReq } = await payable(A, { currency: 'USD', bank: A.bankUsd });
    const pNpr = await recordPayout(U.acct, 'accountant', nprReq, '400.00');
    const pUsd = await recordPayout(U.acct, 'accountant', usdReq, '100.00', {
      fromBankAccountId: A.bankUsd,
      fxRate: '135',
      fxSource: 'NRB',
      fxDate: '2026-11-20',
    });

    const err = await httpErrorOf(
      asUser(U.acct, 'accountant', (batches) =>
        batches.create({ fromBankAccountId: A.bank, payoutIds: [pNpr.id, pUsd.id] }, randomUUID()),
      ),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('BATCH_MIXED_CURRENCY');
  });

  it('I4 a retired account is refused', async () => {
    const w = await newWorld();
    const acct = await staffIn(w, 'accountant');
    const fin = await staffIn(w, 'finance');
    roleMembers.set(w.scope.tenantId, { accountant: [acct], finance: [fin] });
    const prevFu = { ...FU };
    FU.acct = acct;
    FU.founder = fin;
    try {
      const { req } = await payable(w);
      const p1 = await recordPayout(acct, 'accountant', req, '400.00', {}, w);
      await exec(
        w.scope,
        sql`UPDATE app.company_bank_accounts SET status = 'retired', retired_at = now() WHERE id = ${w.bank}`,
      );

      const err = await httpErrorOf(
        asUser(
          acct,
          'accountant',
          (batches) =>
            batches.create({ fromBankAccountId: w.bank, payoutIds: [p1.id] }, randomUUID()),
          w,
        ),
      );
      expect(err.getStatus()).toBe(422);
      expect(bodyOf(err).code).toBe('BANK_ACCOUNT_INVALID');
    } finally {
      FU.acct = prevFu.acct;
      FU.founder = prevFu.founder;
    }
  });
});

describe('payment batch races (K1-K2)', () => {
  it('K1 two creates for the same payout produce one batch', async () => {
    const { req } = await payable();
    const payout = await recordPayout(U.acct, 'accountant', req, '1000.00');

    const outcomes = await settledWithin(10_000, [
      asUser(U.acct, 'accountant', (batches) =>
        batches.create({ fromBankAccountId: A.bank, payoutIds: [payout.id] }, randomUUID()),
      ),
      asUser(U.acct, 'accountant', (batches) =>
        batches.create({ fromBankAccountId: A.bank, payoutIds: [payout.id] }, randomUUID()),
      ),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.find((outcome) => outcome.status === 'rejected');
    if (refused?.status !== 'rejected') throw new Error('expected one create to be refused');
    if (!(refused.reason instanceof HttpException)) throw refused.reason;
    expect(refused.reason.getStatus()).toBe(409);
    expect(bodyOf(refused.reason).code).toBe('BATCH_PAYOUT_NOT_ELIGIBLE');
    expect((await payoutRow(payout.id)).batchId).not.toBeNull();
  });

  it('K2 batch and single confirms on the same request settle without a deadlock', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const p2 = await recordPayout(U.acct, 'accountant', req, '600.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );

    const outcomes = await settledWithin(10_000, [
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            results: [{ payoutId: p1.id, outcome: 'paid', bankReference: `BATCH-${p1.id}` }],
          },
          randomUUID(),
        ),
      ),
      asUser(U.fin2, 'finance', (_batches, payoutsSvc) =>
        payoutsSvc.confirmCommand(p2.id, { expectedVersion: p2.version }, randomUUID()),
      ),
    ]);

    const succeeded = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const refused = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
    );
    expect(succeeded.length).toBeGreaterThan(0);
    for (const { reason } of refused) {
      if (!(reason instanceof HttpException)) throw reason;
      expect(reason.getStatus()).toBe(409);
    }
  });
});

async function readStreamText(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

describe('payment batches: export (I5-I9)', () => {
  it('I5 export stores the bank file and counts it', async () => {
    const { req } = await payable();
    const pLate = await recordPayout(U.acct, 'accountant', req, '400.00', { paidOn: '2026-11-21' });
    const pEarly = await recordPayout(U.acct, 'accountant', req, '600.00', {
      paidOn: '2026-11-19',
    });
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [pLate.id, pEarly.id] }, randomUUID()),
    );

    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );
    expect(exported.status).toBe('exported');
    expect(exported.exportCount).toBe(1);
    expect(exported.exportDocumentId).not.toBeNull();
    expect(exported.formatConfirmed).toBe(false);

    const doc = await asUser(U.acct, 'accountant', (_b, _p, docs) =>
      docs.get(A.scope, exported.exportDocumentId!),
    );
    const ver = doc.versions[0]!;
    expect(ver.status).toBe('clean');
    const [verRow] = await read((tx) =>
      tx
        .select({ storageKey: documentVersions.storageKey })
        .from(documentVersions)
        .where(eq(documentVersions.id, ver.id)),
    );
    const csv = await readStreamText(await storage.openClean(verRow!.storageKey));
    const lines = csv.slice(0, -2).split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('"Format not confirmed by the bank"');
    expect(lines[1]!.startsWith('"Batch","Line",')).toBe(true);
    expect(lines[2]).toContain(`"${pEarly.id}"`);
    expect(lines[3]).toContain(`"${pLate.id}"`);
    expect((await auditActions(created.id)).map((a) => a.action)).toContain(
      'payables.payout_batch.exported',
    );
  });

  it('I6 export can be repeated and every export is counted', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    const first = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );
    const second = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: first.version }, randomUUID()),
    );
    expect(second.exportCount).toBe(2);
    expect(second.exportDocumentId).not.toBe(first.exportDocumentId);

    const doc = await asUser(U.acct, 'accountant', (_b, _p, docs) =>
      docs.get(A.scope, second.exportDocumentId!),
    );
    expect(doc.versions[0]!.filename.endsWith('-bank-file-2.csv')).toBe(true);
    const exportAudits = (await auditActions(created.id)).filter(
      (a) => a.action === 'payables.payout_batch.exported',
    );
    expect(exportAudits).toHaveLength(2);
  });

  it('I7 the label goes once the bank format is confirmed', async () => {
    const w = await newWorld();
    const acct = await staffIn(w, 'accountant');
    const fin = await staffIn(w, 'finance');
    roleMembers.set(w.scope.tenantId, { accountant: [acct], finance: [fin] });
    const prevFu = { ...FU };
    FU.acct = acct;
    FU.founder = fin;
    try {
      const { req } = await payable(w);
      const p1 = await recordPayout(acct, 'accountant', req, '400.00', {}, w);
      const created = await asUser(
        acct,
        'accountant',
        (batches) =>
          batches.create({ fromBankAccountId: w.bank, payoutIds: [p1.id] }, randomUUID()),
        w,
      );
      await withTx(
        db,
        w.scope,
        { kind: 'user', id: fin, correlationId: 'test-corr' },
        async (tx) => {
          await new SettingsService(db).set(tx, 'payables.bank_file_format_confirmed', true);
        },
      );
      const exported = await asUser(
        acct,
        'accountant',
        (batches) => batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
        w,
      );
      expect(exported.formatConfirmed).toBe(true);
      const doc = await asUser(
        acct,
        'accountant',
        (_b, _p, docs) => docs.get(w.scope, exported.exportDocumentId!),
        w,
      );
      const [verRow] = await read(
        (tx) =>
          tx
            .select({ storageKey: documentVersions.storageKey })
            .from(documentVersions)
            .where(eq(documentVersions.id, doc.versions[0]!.id)),
        w.scope,
      );
      const csv = await readStreamText(await storage.openClean(verRow!.storageKey));
      expect(csv.startsWith('"Batch","Line",')).toBe(true);
    } finally {
      FU.acct = prevFu.acct;
      FU.founder = prevFu.founder;
    }
  });

  it('I8 a payee without an account stops the export', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    await exec(A.scope, sql`UPDATE app.payouts SET payee_bank_last4 = NULL WHERE id = ${p1.id}`);
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    const err = await httpErrorOf(
      asUser(U.acct, 'accountant', (batches) =>
        batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
      ),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('BATCH_PAYEE_BANK_MISSING');
    expect(bodyOf(err).details?.payoutIds).toBe(p1.id);
    const docs = await read((tx) =>
      tx
        .select()
        .from(documents)
        .where(and(eq(documents.ownerType, 'payout_batch'), eq(documents.ownerId, created.id))),
    );
    expect(docs).toHaveLength(0);
  });

  it('I9 a repeated export key replays the answer', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    const key = randomUUID();
    const first = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, key),
    );
    const second = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, key),
    );
    expect(second).toEqual(first);
    expect(second.exportCount).toBe(1);
    const docs = await read((tx) =>
      tx
        .select()
        .from(documents)
        .where(and(eq(documents.ownerType, 'payout_batch'), eq(documents.ownerId, created.id))),
    );
    expect(docs).toHaveLength(1);
  });
});

describe('payment batches: confirm (I10-I16)', () => {
  it('I10 a second person confirms the whole batch', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const p2 = await recordPayout(U.acct, 'accountant', req, '600.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id, p2.id] }, randomUUID()),
    );
    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );

    const confirmed = await asUser(U.fin, 'finance', (batches) =>
      batches.confirm(
        exported.id,
        {
          expectedVersion: exported.version,
          results: [
            { payoutId: p1.id, outcome: 'paid', bankReference: `UTR-${p1.id.slice(0, 6)}` },
            { payoutId: p2.id, outcome: 'paid', bankReference: `UTR-${p2.id.slice(0, 6)}` },
          ],
        },
        randomUUID(),
      ),
    );
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.totalAmount).toBe('1000.00');
    const r1 = await payoutRow(p1.id);
    const r2 = await payoutRow(p2.id);
    expect(r1.status).toBe('confirmed');
    expect(r1.number).toMatch(/^PV-/);
    expect(r1.bankReference).toBe(`UTR-${p1.id.slice(0, 6)}`);
    expect(r2.status).toBe('confirmed');
    expect(r2.number).toMatch(/^PV-/);
    expect(r2.bankReference).toBe(`UTR-${p2.id.slice(0, 6)}`);
    expect((await auditActions(created.id)).map((a) => a.action)).toContain(
      'payables.payout_batch.confirmed',
    );
  });

  it('I11 confirm is all or none', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const p2 = await recordPayout(U.acct, 'accountant', req, '600.00', {}, A, 'quarantined');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id, p2.id] }, randomUUID()),
    );
    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );

    const err = await httpErrorOf(
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            results: [
              { payoutId: p1.id, outcome: 'paid', bankReference: `ALL-${p1.id.slice(0, 6)}` },
              { payoutId: p2.id, outcome: 'paid', bankReference: `ALL-${p2.id.slice(0, 6)}` },
            ],
          },
          randomUUID(),
        ),
      ),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('PAYOUT_PROOF_REQUIRED');
    const after = await asUser(U.fin, 'finance', (batches) => batches.get(exported.id));
    expect(after.status).toBe('exported');
    expect(after.version).toBe(exported.version);
    const r1 = await payoutRow(p1.id);
    const r2 = await payoutRow(p2.id);
    expect(r1.status).toBe('recorded');
    expect(r1.number).toBeNull();
    expect(r2.status).toBe('recorded');
    expect(r2.number).toBeNull();
  });

  it('I12 a payment the bank did not make is rejected', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const p2 = await recordPayout(U.acct, 'accountant', req, '600.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id, p2.id] }, randomUUID()),
    );
    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );

    const confirmed = await asUser(U.fin, 'finance', (batches) =>
      batches.confirm(
        exported.id,
        {
          expectedVersion: exported.version,
          results: [
            { payoutId: p1.id, outcome: 'paid', bankReference: `PART-${p1.id.slice(0, 6)}` },
            { payoutId: p2.id, outcome: 'failed', failureReason: 'Account closed' },
          ],
        },
        randomUUID(),
      ),
    );
    expect(confirmed.totalAmount).toBe('400.00');
    expect(confirmed.payoutCount).toBe(1);
    expect((await payoutRow(p1.id)).status).toBe('confirmed');
    const r2 = await payoutRow(p2.id);
    expect(r2.status).toBe('rejected');
    expect(r2.rejectionReason).toBe('Account closed');
    const confirmAudit = (await auditActions(created.id)).find(
      (a) => a.action === 'payables.payout_batch.confirmed',
    );
    expect(confirmAudit?.meta).toMatchObject({ failedPayoutIds: p2.id });
  });

  it('I13 the results must cover the batch', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const p2 = await recordPayout(U.acct, 'accountant', req, '600.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id, p2.id] }, randomUUID()),
    );
    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );

    const missing = await httpErrorOf(
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            results: [{ payoutId: p1.id, outcome: 'paid', bankReference: 'REF-1' }],
          },
          randomUUID(),
        ),
      ),
    );
    expect(missing.getStatus()).toBe(409);
    expect(bodyOf(missing).code).toBe('BATCH_PAYOUT_NOT_ELIGIBLE');

    const noRef = await httpErrorOf(
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            results: [
              { payoutId: p1.id, outcome: 'paid' },
              { payoutId: p2.id, outcome: 'failed', failureReason: 'No funds' },
            ],
          },
          randomUUID(),
        ),
      ),
    );
    expect(noRef.getStatus()).toBe(400);
    expect(bodyOf(noRef).code).toBe('bad_request');

    const allFailed = await httpErrorOf(
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            results: [
              { payoutId: p1.id, outcome: 'failed', failureReason: 'Bad 1' },
              { payoutId: p2.id, outcome: 'failed', failureReason: 'Bad 2' },
            ],
          },
          randomUUID(),
        ),
      ),
    );
    expect(allFailed.getStatus()).toBe(400);
    expect(bodyOf(allFailed).code).toBe('bad_request');
  });

  it('I14 a draft batch cannot be confirmed', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    const err = await httpErrorOf(
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          created.id,
          {
            expectedVersion: created.version,
            results: [{ payoutId: p1.id, outcome: 'paid', bankReference: 'REF-DRAFT' }],
          },
          randomUUID(),
        ),
      ),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('BATCH_NOT_EXPORTED');
  });

  it('I15 the creator or exporter cannot confirm', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const created = await asUser(U.fin, 'finance', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    const exported = await asUser(U.fin, 'finance', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );

    const err = await httpErrorOf(
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            results: [{ payoutId: p1.id, outcome: 'paid', bankReference: 'REF-SELF' }],
          },
          randomUUID(),
        ),
      ),
    );
    expect(err.getStatus()).toBe(403);
    expect(bodyOf(err).code).toBe('self_verification');
    expect(bodyOf(err).reason).toBe('separation_of_duties');
  });

  it('I16 the only eligible person must give a reason', async () => {
    const { req } = await payable(F);
    const p1 = await recordPayout(FU.acct, 'accountant', req, '400.00', {}, F);
    const created = await asUser(
      FU.founder,
      'founder',
      (batches) => batches.create({ fromBankAccountId: F.bank, payoutIds: [p1.id] }, randomUUID()),
      F,
    );
    const exported = await asUser(
      FU.founder,
      'founder',
      (batches) => batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
      F,
    );

    const refused = await httpErrorOf(
      asUser(
        FU.founder,
        'founder',
        (batches) =>
          batches.confirm(
            exported.id,
            {
              expectedVersion: exported.version,
              results: [{ payoutId: p1.id, outcome: 'paid', bankReference: 'REF-SOLE' }],
            },
            randomUUID(),
          ),
        F,
      ),
    );
    expect(refused.getStatus()).toBe(422);
    expect(bodyOf(refused).code).toBe('sole_eligible_reason_required');

    const ok = await asUser(
      FU.founder,
      'founder',
      (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            soleEligibleReason: 'Only Founder on duty',
            results: [{ payoutId: p1.id, outcome: 'paid', bankReference: 'REF-SOLE' }],
          },
          randomUUID(),
        ),
      F,
    );
    expect(ok.status).toBe('confirmed');
    const confirmAudit = (await auditActions(created.id)).find(
      (a) => a.action === 'payables.payout_batch.confirmed',
    );
    expect(confirmAudit?.meta).toMatchObject({ soleEligibleReason: 'Only Founder on duty' });
  });
});

describe('payment batches: cancel and single-payment refusals (I17-I18)', () => {
  it('I17 cancel frees the payments', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );

    const cancelled = await asUser(U.acct, 'accountant', (batches) =>
      batches.cancel(exported.id, { expectedVersion: exported.version }, randomUUID()),
    );
    expect(cancelled.status).toBe('cancelled');
    const row = await payoutRow(p1.id);
    expect(row.status).toBe('recorded');
    expect(row.batchId).toBeNull();

    const rebound = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    expect(rebound.payoutCount).toBe(1);

    const err = await httpErrorOf(
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          cancelled.id,
          {
            expectedVersion: cancelled.version,
            results: [{ payoutId: p1.id, outcome: 'paid', bankReference: 'REF-CANCEL' }],
          },
          randomUUID(),
        ),
      ),
    );
    expect(err.getStatus()).toBe(409);
    expect(bodyOf(err).code).toBe('invalid_transition');
  });

  it('I18 a batched payment is not handled on its own', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );
    const expectedMsg = `This payment is in batch ${exported.number}. Confirm or cancel the batch first.`;
    const current = await payoutRow(p1.id);

    const cErr = await httpErrorOf(
      asUser(U.fin, 'finance', (_b, p) =>
        p.confirmCommand(p1.id, { expectedVersion: current.version }, randomUUID()),
      ),
    );
    expect(cErr.getStatus()).toBe(409);
    expect(bodyOf(cErr).code).toBe('invalid_transition');
    expect(bodyOf(cErr).message).toBe(expectedMsg);

    const rErr = await httpErrorOf(
      asUser(U.fin, 'finance', (_b, p) =>
        p.reject(p1.id, { expectedVersion: current.version, reason: 'Nope' }, randomUUID()),
      ),
    );
    expect(rErr.getStatus()).toBe(409);
    expect(bodyOf(rErr).code).toBe('invalid_transition');
    expect(bodyOf(rErr).message).toBe(expectedMsg);

    const wErr = await httpErrorOf(
      asUser(U.acct, 'accountant', (_b, p) =>
        p.withdraw(p1.id, { expectedVersion: current.version }, randomUUID()),
      ),
    );
    expect(wErr.getStatus()).toBe(409);
    expect(bodyOf(wErr).code).toBe('invalid_transition');
    expect(bodyOf(wErr).message).toBe(expectedMsg);

    const uErr = await httpErrorOf(
      asUser(U.acct, 'accountant', (_b, p) =>
        p.update(
          p1.id,
          { expectedVersion: current.version, payout: recordBody(req, '400.00') },
          randomUUID(),
        ),
      ),
    );
    expect(uErr.getStatus()).toBe(409);
    expect(bodyOf(uErr).code).toBe('invalid_transition');
    expect(bodyOf(uErr).message).toBe(expectedMsg);

    const extraProof = await proof(req.requestId, 'clean');
    const withProof = await asUser(U.acct, 'accountant', (_b, p) =>
      p.addProof(p1.id, { documentId: extraProof }, randomUUID()),
    );
    expect(withProof.proofDocumentIds).toContain(extraProof);

    await asUser(U.acct, 'accountant', (batches) =>
      batches.cancel(exported.id, { expectedVersion: exported.version }, randomUUID()),
    );
    const afterCancel = await payoutRow(p1.id);
    const confirmed = await asUser(U.fin, 'finance', (_b, p) =>
      p.confirmCommand(p1.id, { expectedVersion: afterCancel.version }, randomUUID()),
    );
    expect(confirmed.status).toBe('confirmed');
  });
});

describe('payment batches: salary batches and reads (I19-I23)', () => {
  it('I19 a salary batch is opened only with the payroll permission', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const p2 = await recordPayout(U.acct, 'accountant', req, '600.00');
    const { batchesService } = makeServices();

    const created = await withTx(
      db,
      A.scope,
      { kind: 'user', id: U.founder, correlationId: 'test-corr' },
      async (tx) =>
        await batchesService.createBatch(
          tx,
          A.scope,
          { kind: 'user', id: U.founder, correlationId: 'test-corr' },
          { fromBankAccountId: A.bank, payoutIds: [p1.id, p2.id], containsSalary: true },
        ),
    );
    const founderGetDraft = await asUser(U.founder, 'founder', (batches) =>
      batches.get(created.id),
    );
    const exported = await asUser(U.founder, 'founder', (batches) =>
      batches.export(created.id, { expectedVersion: founderGetDraft.version }, randomUUID()),
    );
    expect(exported.exportDocumentId).not.toBeNull();

    const acctList = await asUser(U.acct, 'accountant', (batches) =>
      batches.list({ limit: 100, offset: 0 }),
    );
    const listed = acctList.rows.find((r) => r.id === created.id);
    expect(listed).toMatchObject({
      id: created.id,
      totalAmount: '1000.00',
      payoutCount: 2,
      containsSalary: true,
      exportDocumentId: null,
    });

    for (const call of [
      () => asUser(U.acct, 'accountant', (batches) => batches.get(created.id)),
      () =>
        asUser(U.acct, 'accountant', (batches) =>
          batches.export(created.id, { expectedVersion: exported.version }, randomUUID()),
        ),
      () =>
        asUser(U.fin, 'finance', (batches) =>
          batches.confirm(
            created.id,
            {
              expectedVersion: exported.version,
              results: [
                { payoutId: p1.id, outcome: 'paid', bankReference: 'SAL-1' },
                { payoutId: p2.id, outcome: 'paid', bankReference: 'SAL-2' },
              ],
            },
            randomUUID(),
          ),
        ),
      () =>
        asUser(U.acct, 'accountant', (batches) =>
          batches.cancel(created.id, { expectedVersion: exported.version }, randomUUID()),
        ),
    ]) {
      const err = await httpErrorOf(call());
      expect(err.getStatus()).toBe(403);
      expect(bodyOf(err).code).toBe('forbidden');
    }

    const docErr = await httpErrorOf(
      asUser(U.acct, 'accountant', (_b, _p, docs) => docs.get(A.scope, exported.exportDocumentId!)),
    );
    expect(docErr.getStatus()).toBe(404);

    const founderGet = await asUser(U.founder, 'founder', (batches) => batches.get(created.id));
    expect(founderGet.exportDocumentId).toBe(exported.exportDocumentId);
    const founderDoc = await asUser(U.founder, 'founder', (_b, _p, docs) =>
      docs.get(A.scope, exported.exportDocumentId!),
    );
    expect(founderDoc.id).toBe(exported.exportDocumentId);
  });

  it('I20 the list filters and pages, and refuses other roles', async () => {
    const w = await newWorld();
    const acct = await staffIn(w, 'accountant');
    const fin = await staffIn(w, 'finance');
    const sales = await staffIn(w, 'sales');
    roleMembers.set(w.scope.tenantId, { accountant: [acct], finance: [fin] });
    const prevFu = { ...FU };
    FU.acct = acct;
    FU.founder = fin;
    try {
      const { req: r1 } = await payable(w);
      const { req: r2 } = await payable(w, { bank: w.bank2 });
      const p1 = await recordPayout(acct, 'accountant', r1, '100.00', {}, w);
      const p2 = await recordPayout(acct, 'accountant', r1, '200.00', {}, w);
      const p3 = await recordPayout(
        acct,
        'accountant',
        r2,
        '300.00',
        { fromBankAccountId: w.bank2 },
        w,
      );
      const b1 = await asUser(
        acct,
        'accountant',
        (batches) =>
          batches.create({ fromBankAccountId: w.bank, payoutIds: [p1.id] }, randomUUID()),
        w,
      );
      const b2 = await asUser(
        acct,
        'accountant',
        (batches) =>
          batches.create({ fromBankAccountId: w.bank, payoutIds: [p2.id] }, randomUUID()),
        w,
      );
      await asUser(
        acct,
        'accountant',
        (batches) => batches.export(b2.id, { expectedVersion: b2.version }, randomUUID()),
        w,
      );
      const b3 = await asUser(
        acct,
        'accountant',
        (batches) =>
          batches.create({ fromBankAccountId: w.bank2, payoutIds: [p3.id] }, randomUUID()),
        w,
      );

      const exportedOnly = await asUser(
        fin,
        'finance',
        (batches) => batches.list({ status: 'exported', limit: 25, offset: 0 }),
        w,
      );
      expect(exportedOnly.total).toBe(1);
      expect(exportedOnly.rows.map((r) => r.id)).toEqual([b2.id]);

      const bank2Only = await asUser(
        fin,
        'finance',
        (batches) => batches.list({ fromBankAccountId: w.bank2, limit: 25, offset: 0 }),
        w,
      );
      expect(bank2Only.total).toBe(1);
      expect(bank2Only.rows.map((r) => r.id)).toEqual([b3.id]);

      const paged = await asUser(
        fin,
        'finance',
        (batches) => batches.list({ limit: 1, offset: 0 }),
        w,
      );
      expect(paged.total).toBe(3);
      expect(paged.rows).toHaveLength(1);
      expect(b1.id).toBeTruthy();

      const salesErr = await httpErrorOf(
        asUser(sales, 'sales', (batches) => batches.list({ limit: 25, offset: 0 }), w),
      );
      expect(salesErr.getStatus()).toBe(403);
      expect(bodyOf(salesErr).code).toBe('forbidden');
    } finally {
      FU.acct = prevFu.acct;
      FU.founder = prevFu.founder;
    }
  });

  it('I21 bank references must be unique per account', async () => {
    const { req } = await payable();
    const existingRef = `UNIQ-${randomUUID().slice(0, 8)}`;
    const existing = await recordPayout(U.acct, 'accountant', req, '100.00', {
      bankReference: existingRef,
    });
    await asUser(U.fin, 'finance', (_b, p) =>
      p.confirmCommand(existing.id, { expectedVersion: existing.version }, randomUUID()),
    );

    const p1 = await recordPayout(U.acct, 'accountant', req, '200.00');
    const p2 = await recordPayout(U.acct, 'accountant', req, '300.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id, p2.id] }, randomUUID()),
    );
    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );

    const dupInBatch = await httpErrorOf(
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            results: [
              { payoutId: p1.id, outcome: 'paid', bankReference: 'REF 1' },
              { payoutId: p2.id, outcome: 'paid', bankReference: ' ref  1 ' },
            ],
          },
          randomUUID(),
        ),
      ),
    );
    expect(dupInBatch.getStatus()).toBe(409);
    expect(bodyOf(dupInBatch).code).toBe('DUPLICATE_BANK_REFERENCE');
    expect((await payoutRow(p1.id)).status).toBe('recorded');
    expect((await payoutRow(p2.id)).status).toBe('recorded');

    const dupExisting = await httpErrorOf(
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            results: [
              { payoutId: p1.id, outcome: 'paid', bankReference: existingRef },
              {
                payoutId: p2.id,
                outcome: 'paid',
                bankReference: `UNIQ-OTHER-${randomUUID().slice(0, 6)}`,
              },
            ],
          },
          randomUUID(),
        ),
      ),
    );
    expect(dupExisting.getStatus()).toBe(409);
    expect(bodyOf(dupExisting).code).toBe('DUPLICATE_BANK_REFERENCE');
    expect((await payoutRow(p1.id)).status).toBe('recorded');
    expect((await payoutRow(p2.id)).status).toBe('recorded');
  });

  it('I22 payouts show their batch', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const pOther = await recordPayout(U.acct, 'accountant', req, '200.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );

    const list = await asUser(U.acct, 'accountant', (_b, p) =>
      p.list({ batchId: created.id, limit: 25, offset: 0 }),
    );
    expect(list.total).toBe(1);
    expect(list.rows.map((r) => r.id)).toEqual([p1.id]);
    expect(list.rows[0]!.batchId).toBe(created.id);
    expect(list.rows[0]!.batchNumber).toBe(created.number);
    expect(list.rows.map((r) => r.id)).not.toContain(pOther.id);

    const detail = await asUser(U.acct, 'accountant', (_b, p) => p.get(p1.id));
    expect(detail.batchId).toBe(created.id);
    expect(detail.batchNumber).toBe(created.number);
  });

  it('I23 the service form makes a salary batch without a permission check', async () => {
    const { req } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req, '400.00');
    const { batchesService } = makeServices();
    const created = await withTx(
      db,
      A.scope,
      { kind: 'user', id: U.sales, correlationId: 'test-corr' },
      async (tx) =>
        await batchesService.createBatch(
          tx,
          A.scope,
          { kind: 'user', id: U.sales, correlationId: 'test-corr' },
          { fromBankAccountId: A.bank, payoutIds: [p1.id], containsSalary: true },
        ),
    );
    expect(created.number).toMatch(/^PB-/);
    const [row] = await read((tx) =>
      tx.select().from(payoutBatches).where(eq(payoutBatches.id, created.id)),
    );
    expect(row?.containsSalary).toBe(true);
    expect((await auditActions(created.id)).map((a) => a.action)).toContain(
      'payables.payout_batch.created',
    );
  });

  it('BUG-A6 batch confirm and single payout record serialize on the same bank: advisory lock key', async () => {
    const { req: req1 } = await payable();
    const { req: req2 } = await payable();
    const p1 = await recordPayout(U.acct, 'accountant', req1, '400.00');
    const created = await asUser(U.acct, 'accountant', (batches) =>
      batches.create({ fromBankAccountId: A.bank, payoutIds: [p1.id] }, randomUUID()),
    );
    const exported = await asUser(U.acct, 'accountant', (batches) =>
      batches.export(created.id, { expectedVersion: created.version }, randomUUID()),
    );
    const sharedRef = `UTR-RACE-${randomUUID().slice(0, 8)}`;

    const results = await Promise.allSettled([
      asUser(U.fin, 'finance', (batches) =>
        batches.confirm(
          exported.id,
          {
            expectedVersion: exported.version,
            results: [{ payoutId: p1.id, outcome: 'paid', bankReference: sharedRef }],
          },
          randomUUID(),
        ),
      ),
      recordPayout(U.acct, 'accountant', req2, '400.00', { bankReference: sharedRef }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const err = rejected[0]!.reason as { getStatus?: () => number; getResponse?: () => unknown };
    expect(err.getStatus?.()).toBe(409);
    expect((err.getResponse?.() as { code?: string }).code).toBe('DUPLICATE_BANK_REFERENCE');
  });
});
