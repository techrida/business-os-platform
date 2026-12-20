import { randomUUID } from 'node:crypto';

import { type Permission, type RecordPayoutBody, type RoleKey, type Scope } from '@bos/contracts';
import {
  createCompanyBankAccount,
  createCostCenter,
  createDb,
  createDepartment,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  paymentRequests,
  payouts,
  postingEvents,
  vendorBills,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { CoreConfig } from '../../../platform/config/config';
import type { Db } from '../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { grantsOf, staffPrincipal } from '../../../testing/test/principal';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { VendorBillsService } from '../../payables/bills/vendor-bills.service';
import {
  drizzlePayoutHeadLoader,
  drizzlePayoutProofFrozen,
  PayoutDocumentOwnerPolicy,
} from '../payout-owner.policy';
import { PayoutReadService } from '../payout-read.service';
import { PayoutsService } from '../payouts.service';
import { VendorPayeeHandler } from '../vendor-payee.handler';

export function createPayoutsStaffHelpers(deps: {
  getDb: () => Db;
  getScope: () => TxScope;
  ledger: LedgerService;
  roleMembers: Map<string, Partial<Record<RoleKey, string[]>>>;
  now: Date;
  correlationId?: string;
}) {
  const correlationId = deps.correlationId ?? 'payouts-test';

  function staffCaller(userId: string, role: RoleKey) {
    const scope = deps.getScope();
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
        actor: { kind: 'user' as const, id: userId, correlationId },
        principal,
      }),
    };
    const authz = {
      assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
        const decision = can(principal, action, ref);
        if (!decision.allowed) {
          throw new Error(`test role ${role} lacks ${action}: ${decision.reason}`);
        }
      },
    };
    return { caller, authz };
  }

  const directory = {
    userIdsWithRole: (w: TxScope, role: RoleKey) =>
      Promise.resolve(deps.roleMembers.get(w.tenantId)?.[role] ?? []),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };

  function payoutsAs(userId: string, role: RoleKey): PayoutsService {
    const db = deps.getDb();
    const { caller, authz } = staffCaller(userId, role);
    const audit = new AuditService(db);
    const notify = new NotifyService(db, {} as CoreConfig, directory, {
      add: () => Promise.resolve(),
    } as never);
    const service = new PayoutsService(
      db,
      audit,
      authz as unknown as AuthzService,
      caller,
      {} as DocumentsService,
      new EventsService(),
      deps.ledger,
      new MoneyService(db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
      notify,
      new NumberingService(),
      new PayoutReadService(db),
    );
    service.registerPayeeHandler(new VendorPayeeHandler(deps.ledger));
    return service;
  }

  function billsAs(userId: string): VendorBillsService {
    const db = deps.getDb();
    const { caller } = staffCaller(userId, 'accountant');
    const audit = new AuditService(db);
    const notify = {
      notifyUser: vi.fn(() => Promise.resolve(undefined)),
      notifyRole: vi.fn(() => Promise.resolve(undefined)),
    };
    const approvals = new ApprovalsService(db, audit, notify, directory, caller, () => deps.now);
    return new VendorBillsService(
      db,
      approvals,
      audit,
      new SettingsService(db),
      caller,
      () => deps.now,
      deps.ledger,
    );
  }

  return { staffCaller, directory, payoutsAs, billsAs };
}

export interface PayoutWorld {
  scope: TxScope;
  idpOrgId: string;
  bank: string;
  expense: string;
  exempt: string;
}

export interface PayoutVendor {
  vendorId: string;
  vendorBankId: string;
}

export interface PayoutBill {
  billId: string;
  openItemId: string;
  number: string;
  payable: string;
}

export interface PayoutRequest {
  requestId: string;
  lineIds: string[];
}

export interface PayoutsWorldHarnessOptions {
  rls: boolean;
  max?: number;
  now?: Date;
  paidOn?: string;
  withDocuments?: boolean;
}

export async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

export const bodyOf = (e: HttpException) =>
  e.getResponse() as {
    code?: string;
    message?: string;
    reason?: string;
    details?: Record<string, unknown>;
  };

export const codeOf = (e: HttpException) => bodyOf(e).code;

export async function settledWithin(ms: number, promises: readonly Promise<unknown>[]) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.allSettled(promises),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`not settled within ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function createPayoutsWorldHarness(options: PayoutsWorldHarnessOptions) {
  const now = options.now ?? new Date('2026-11-09T04:00:00Z');
  const paidOn = options.paidOn ?? '2026-11-20';
  const ledger = new LedgerService();

  const testDb: TestDatabase = await createTestDatabase();
  const ownerHandle: DbHandle = createDb(testDb.ownerUrl, { max: 2 });
  const appHandle: DbHandle = createDb(options.rls ? testDb.appUrl : testDb.appNoRlsUrl, {
    max: options.max ?? 10,
  });
  appHandle.pool.on('error', () => undefined);
  const db: Db = appHandle.db as unknown as Db;
  const appPool = appHandle.pool;
  const ownerPool = ownerHandle.pool;

  const roleMembers = new Map<string, Partial<Record<RoleKey, string[]>>>();

  function callerFor(
    scope: TxScope,
    userId: string,
    role: RoleKey,
    customGrants?: Map<Permission, Scope>,
  ) {
    const principal: Principal = staffPrincipal({
      userId,
      ...scope,
      roles: [role],
      grants: customGrants ?? grantsOf(role),
    });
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
          throw new ForbiddenException({
            code: 'forbidden',
            message: 'Forbidden',
            reason: d.reason,
          });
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

  async function newWorld(): Promise<PayoutWorld> {
    const tenant = await createTenantWithEntity(appPool);
    const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
    const bank = (
      await createCompanyBankAccount(appPool, { ...scope, name: 'Operating', last4: 'OPA1' })
    ).id;
    const expense = (await createExpenseAccount(appPool, scope)).id;
    const { rows } = await withTx(db, scope, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
            VALUES (${scope.tenantId}, 'EXEMPT', 'Exempt', 'exempt', 0, false, '2020-01-01') RETURNING id`,
      ),
    );
    const exempt = (rows[0] as { id: string }).id;
    return { scope, idpOrgId: tenant.idpOrgId, bank, expense, exempt };
  }

  const staffIn = async (w: PayoutWorld, roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...w.scope, idpOrgId: w.idpOrgId, roleKeys: [roleKey] }))
      .userId;

  const A = await newWorld();
  const otherEntityId = randomUUID();
  await withTx(db, A.scope, systemActor('test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${otherEntityId}, ${A.scope.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                  ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
    ),
  );
  const scopeB: TxScope = { tenantId: A.scope.tenantId, organizationId: otherEntityId };

  const U = {
    acct: await staffIn(A, 'accountant'),
    acct2: await staffIn(A, 'accountant'),
    fin: await staffIn(A, 'finance'),
    fin2: await staffIn(A, 'finance'),
    proc: await staffIn(A, 'procurement'),
    mgmt: await staffIn(A, 'management'),
    req: await staffIn(A, 'operations_officer'),
  };
  const deptA = (await createDepartment(appPool, A.scope)).departmentId;
  roleMembers.set(A.scope.tenantId, { finance: [U.fin, U.fin2], accountant: [U.acct, U.acct2] });

  const F = await newWorld();
  const FU = {
    founder: await staffIn(F, 'founder'),
    acct: await staffIn(F, 'accountant'),
  };
  roleMembers.set(F.scope.tenantId, { founder: [FU.founder], accountant: [FU.acct] });

  function payoutsAs(
    userId: string,
    role: RoleKey,
    w: PayoutWorld = A,
    customGrants?: Map<Permission, Scope>,
  ): PayoutsService {
    const { caller, authz } = callerFor(w.scope, userId, role, customGrants);
    const audit = new AuditService(db);
    const notify = new NotifyService(db, {} as CoreConfig, directory, {
      add: () => Promise.resolve(),
    } as never);
    let documents: DocumentsService = {} as never;
    if (options.withDocuments) {
      documents = new DocumentsService(db, {} as never, {} as never, {} as never, authz, audit);
      documents.registerOwner(
        new PayoutDocumentOwnerPolicy(drizzlePayoutHeadLoader(db), drizzlePayoutProofFrozen(db)),
      );
    }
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

  function billsAs(userId: string, role: RoleKey, w: PayoutWorld = A): VendorBillsService {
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

  let panSeq = 0;

  async function vendor(w: PayoutWorld = A): Promise<PayoutVendor> {
    const { partyId } = await createParty(appPool, {
      tenantId: w.scope.tenantId,
      kind: 'vendor',
      organizationId: w.scope.organizationId,
    });
    const maker = w === A ? U.proc : FU.acct;
    const checker = w === A ? U.mgmt : FU.founder;
    const pan = String(600_000_000 + (panSeq += 1));
    await withTx(db, w.scope, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.parties SET legal_name = ${`Vendor ${partyId.slice(0, 6)}`}, pan_vat_no = ${pan}
            WHERE tenant_id = ${w.scope.tenantId} AND id = ${partyId}`,
      );
      await tx.execute(
        sql`INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
            VALUES (${partyId}, ${w.scope.tenantId}, 'approved', ${maker}, ${checker})`,
      );
    });
    for (const s of w === A ? [A.scope, scopeB] : [w.scope]) {
      await withTx(db, s, systemActor('test'), (tx) =>
        tx.execute(
          sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
              VALUES (${s.tenantId}, ${s.organizationId}, ${partyId}, true)`,
        ),
      );
    }
    const vendorBankId = randomUUID();
    await withTx(db, w.scope, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.vendor_bank_accounts (id, tenant_id, vendor_id, bank_name, account_name,
              account_number_enc, account_fingerprint, last4, status, proposed_by, proposed_via)
            VALUES (${vendorBankId}, ${w.scope.tenantId}, ${partyId}, 'Nabil Bank', 'Vendor Pvt Ltd',
                    decode('00', 'hex'), ${`fp-${randomUUID()}`}, '4321', 'proposed', ${maker}, 'staff')`,
      ),
    );
    return { vendorId: partyId, vendorBankId };
  }

  async function approvedBill(
    v: PayoutVendor,
    w: PayoutWorld = A,
    amount = '1000.00',
  ): Promise<PayoutBill> {
    const enterer = w === A ? U.acct : FU.acct;
    const { rows } = await withTx(db, w.scope, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
            VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, 'vendor_bill_intake', ${v.vendorId})
            RETURNING id`,
      ),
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
    const number = `BILL-${randomUUID().slice(0, 8)}`;
    const { item } = await withTx(db, w.scope, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.vendor_bills SET status = 'approved', number = ${number} WHERE id = ${bill.id}`,
      );
      return ledger.openItem(tx, w.scope, systemActor('test'), {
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
      });
    });
    return { billId: bill.id, openItemId: item.id, number, payable: amount };
  }

  async function purchaseOrder(vendorId: string): Promise<string> {
    const prId = randomUUID();
    const costCenterId = (await createCostCenter(appPool, A.scope)).costCenterId;
    await withTx(db, A.scope, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
              requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
            VALUES (${prId}, ${A.scope.tenantId}, ${A.scope.organizationId}, 'goods', ${deptA}, ${U.req},
                    ${costCenterId}, 'Advance', '2026-12-01', 'FIN-2083', 'NPR')`,
      );
      await tx.execute(
        sql`UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = 1000,
              estimated_total_npr = 1000, number = ${`PR-P-${prId.slice(0, 8)}`} WHERE id = ${prId}`,
      );
    });
    const id = randomUUID();
    const seq = (panSeq += 1);
    await withTx(db, A.scope, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year,
              purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
              approved_total_npr, approved_band, created_by)
            VALUES (${id}, ${A.scope.tenantId}, ${A.scope.organizationId}, ${`PO-P-${seq}`}, ${seq}, '2082/83',
                    ${prId}, ${vendorId}, 'NPR', 30, 1000, 1, 1000, 'base', ${U.proc})`,
      ),
    );
    return id;
  }

  async function requestFor(
    v: PayoutVendor,
    allocations: { openItemId: string; amount: string }[],
    opts: {
      w?: PayoutWorld;
      status?: 'draft' | 'pending_approval' | 'approved';
      paymentType?: 'settlement' | 'advance';
      currency?: 'NPR' | 'USD';
      bank?: string;
      number?: string;
    } = {},
  ): Promise<PayoutRequest> {
    const w = opts.w ?? A;
    const requester = w === A ? U.fin2 : FU.founder;
    const requestId = randomUUID();
    const total = allocations
      .reduce((sum, a) => sum + Math.round(Number(a.amount) * 100), 0)
      .toString();
    const poId = opts.paymentType === 'advance' ? await purchaseOrder(v.vendorId) : null;
    await withTx(db, w.scope, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.payment_requests (id, tenant_id, organization_id, vendor_id, payment_type, currency,
              total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by,
              purchase_order_id, number, number_seq, fiscal_year)
            VALUES (${requestId}, ${w.scope.tenantId}, ${w.scope.organizationId}, ${v.vendorId},
                    ${opts.paymentType ?? 'settlement'}, ${opts.currency ?? 'NPR'}, ${total}::numeric / 100,
                    ${opts.bank ?? w.bank},
                    ${v.vendorBankId}, '4321', ${opts.status ?? 'approved'}, ${requester}, ${poId},
                    ${opts.number ?? null}, ${opts.number === undefined ? null : (panSeq += 1)},
                    ${opts.number === undefined ? null : '2082/83'})`,
      ),
    );
    const lineIds: string[] = [];
    for (const [index, a] of allocations.entries()) {
      const { rows } = await withTx(db, w.scope, systemActor('test'), (tx) =>
        tx.execute(
          sql`INSERT INTO app.payment_request_lines (tenant_id, organization_id, payment_request_id, line_no,
                open_item_id, amount)
              VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${requestId}, ${index + 1},
                      ${a.openItemId}, ${a.amount}) RETURNING id`,
        ),
      );
      lineIds.push((rows[0] as { id: string }).id);
    }
    return { requestId, lineIds };
  }

  async function payable(
    w: PayoutWorld = A,
  ): Promise<{ v: PayoutVendor; bill: PayoutBill; req: PayoutRequest }> {
    const v = await vendor(w);
    const bill = await approvedBill(v, w);
    const req = await requestFor(v, [{ openItemId: bill.openItemId, amount: '1000.00' }], { w });
    return { v, bill, req };
  }

  async function proof(
    requestId: string,
    status: 'clean' | 'quarantined' = 'clean',
    w: PayoutWorld = A,
  ): Promise<string> {
    return withTx(db, w.scope, systemActor('test'), async (tx) => {
      const { rows } = await tx.execute(
        sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
            VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, 'payout', ${requestId}) RETURNING id`,
      );
      const documentId = (rows[0] as { id: string }).id;
      await tx.execute(
        sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
              declared_mime, size_bytes, storage_key, status)
            VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${documentId}, 1, 'slip.pdf',
                    'application/pdf', 1024, ${`${w.scope.tenantId}/${randomUUID()}`}, ${status})`,
      );
      return documentId;
    });
  }

  const recordBody = (
    req: PayoutRequest,
    amount: string,
    over: Partial<RecordPayoutBody> = {},
  ): RecordPayoutBody => ({
    paymentRequestId: req.requestId,
    method: 'bank_transfer',
    paidOn,
    lines: [{ sourceKind: 'payment_request_line', paymentRequestLineId: req.lineIds[0], amount }],
    ...over,
  });

  async function auditActions(entityId: string): Promise<string[]> {
    const { rows } = await ownerPool.query<{ action: string }>(
      'SELECT action FROM audit.audit_events WHERE entity_id = $1',
      [entityId],
    );
    return rows.map((r) => r.action);
  }

  const payoutRow = async (id: string, w: PayoutWorld = A) => {
    const rows = await withTx(
      db,
      w.scope,
      systemActor('test'),
      (tx) => tx.select().from(payouts).where(eq(payouts.id, id)),
      READ_ONLY,
    );
    return rows[0]!;
  };

  const billStatus = async (id: string, w: PayoutWorld = A) => {
    const rows = await withTx(
      db,
      w.scope,
      systemActor('test'),
      (tx) =>
        tx.select({ status: vendorBills.status }).from(vendorBills).where(eq(vendorBills.id, id)),
      READ_ONLY,
    );
    return rows[0]!.status;
  };

  const requestStatus = async (id: string, w: PayoutWorld = A) => {
    const rows = await withTx(
      db,
      w.scope,
      systemActor('test'),
      (tx) =>
        tx
          .select({ status: paymentRequests.status })
          .from(paymentRequests)
          .where(eq(paymentRequests.id, id)),
      READ_ONLY,
    );
    return rows[0]!.status;
  };

  const postingEventsOf = (sourceId: string, event: string, w: PayoutWorld = A) =>
    withTx(
      db,
      w.scope,
      systemActor('test'),
      (tx) =>
        tx
          .select()
          .from(postingEvents)
          .where(and(eq(postingEvents.sourceId, sourceId), eq(postingEvents.event, event))),
      READ_ONLY,
    );

  return {
    now,
    paidOn,
    testDb,
    db,
    appPool,
    ownerPool,
    ledger,
    A,
    F,
    scopeB,
    deptA,
    U,
    FU,
    roleMembers,
    directory,
    callerFor,
    payoutsAs,
    billsAs,
    newWorld,
    staffIn,
    vendor,
    approvedBill,
    purchaseOrder,
    requestFor,
    payable,
    proof,
    recordBody,
    auditActions,
    payoutRow,
    billStatus,
    requestStatus,
    postingEventsOf,
    close: async () => {
      await appHandle.close();
      await ownerHandle.close();
      await testDb.drop();
    },
  };
}
