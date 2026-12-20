import { randomUUID } from 'node:crypto';

import { type Permission, type RoleKey, type Scope } from '@bos/contracts';
import {
  approvalRequests,
  createDb,
  createDepartment,
  createExpenseAccount,
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import { can } from '../../../../platform/authz/can';
import type { Principal } from '../../../../platform/authz/principal';
import type { Db } from '../../../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../../platform/db/tx';
import {
  asSecondPerson,
  SKIP_LIVE_PUBLISHER_CHECK,
} from '../../../../../test/support/second-person';
import { grantsOf, staffPrincipal } from '../../../../testing/test/principal';
import { ApprovalsAdminService } from '../../../approvals/admin.service';
import type { ApprovalsService } from '../../../approvals/requests.service';
import {
  MATCH_EXCEPTION_DOCUMENT_TYPE,
  MATCH_EXCEPTION_WORKFLOW_SPEC,
  VENDOR_BILL_DOCUMENT_TYPE,
  VENDOR_BILL_WORKFLOW_SPEC,
} from '../vendor-bill.rules';
import type { VendorBillsService } from '../vendor-bills.service';

export interface BillsHarnessOptions {
  rls: boolean;
  now?: Date;
  correlationId?: string;
  withOwnerPool?: boolean;
  withSuperPool?: boolean;
  withSecondEntity?: boolean;
  withSecondEntityExpense?: boolean;
  withDepartment?: boolean;
  withPortalUser?: boolean;
  withMatchExceptionWorkflow?: boolean;
  withTds?: boolean;
  withExtraTaxCodes?: boolean;
  /** Reuse an existing DB/pool (e.g. from createLoaderHarness) instead of creating a new TestDatabase. */
  existing?: {
    db: Db;
    appPool: DbHandle['pool'];
  };
}

export interface BillsUsers {
  req: string;
  proc: string;
  acct: string;
  acct2: string;
  fin: string;
  mgmt: string;
  founder: string;
  wh: string;
  portal: string;
}

export interface BillsCallerState {
  userId: string;
  role: RoleKey;
  scope: TxScope | null;
  grants?: Map<Permission, Scope> | undefined;
  departmentId?: string | null;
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

export const codeOf = (e: HttpException) => (e.getResponse() as { code?: string }).code;

export const errorBodyOf = (e: HttpException) =>
  e.getResponse() as { code?: string; message?: string; details?: Record<string, string> };

export async function createBillsHarness(options: BillsHarnessOptions) {
  const now = options.now ?? new Date('2026-11-09T04:00:00Z');
  const correlationId = options.correlationId ?? 'test-corr';

  let testDb: TestDatabase | undefined;
  let appHandle: DbHandle | undefined;
  let ownerHandle: DbHandle | undefined;
  let superHandle: DbHandle | undefined;

  let db: Db;
  let appPool: DbHandle['pool'];

  if (options.existing) {
    db = options.existing.db;
    appPool = options.existing.appPool;
  } else {
    testDb = await createTestDatabase();
    appHandle = createDb(options.rls ? testDb.appUrl : testDb.appNoRlsUrl, { max: 8 });
    db = appHandle.db as unknown as Db;
    appPool = appHandle.pool;
    if (options.withOwnerPool) {
      ownerHandle = createDb(testDb.ownerUrl, { max: 2 });
    }
    if (options.withSuperPool) {
      superHandle = createDb(testDb.adminUrl, { max: 2 });
    }
  }

  const tenant = await createTenantWithEntity(appPool);
  const scopeA: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  let scopeB: TxScope = scopeA;
  if (options.withSecondEntity) {
    const otherEntityId = randomUUID();
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
            VALUES (${otherEntityId}, ${scopeA.tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                    ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
      ),
    );
    scopeB = { tenantId: scopeA.tenantId, organizationId: otherEntityId };
  }

  const staff = async (roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId, roleKeys: [roleKey] }))
      .userId;

  const U: BillsUsers = {
    req: options.withSecondEntity ? await staff('operations_officer') : '',
    proc: await staff('procurement'),
    acct: await staff('accountant'),
    acct2: await staff('accountant'),
    fin: await staff('finance'),
    mgmt: await staff('management'),
    founder: await staff('founder'),
    wh: options.withSecondEntity ? await staff('warehouse') : '',
    portal: options.withPortalUser ? (await createPortalUser(appPool, tenant)).userId : '',
  };

  const roles: Partial<Record<RoleKey, string[]>> = {
    accountant: [U.acct, U.acct2],
    finance: [U.fin],
    management: [U.mgmt],
    founder: [U.founder],
  };

  const deptA = options.withDepartment
    ? (await createDepartment(appPool, scopeA)).departmentId
    : '';

  const vat = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
          VALUES (${scopeA.tenantId}, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01') RETURNING id`,
    ),
  );
  const vatCode = (vat.rows[0] as { id: string }).id;
  const expenseAccountId = (await createExpenseAccount(appPool, scopeA)).id;
  const expenseAccountB = options.withSecondEntityExpense
    ? (await createExpenseAccount(appPool, scopeB)).id
    : '';

  let tdsCode = '';
  if (options.withTds) {
    const tds = await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.withholding_codes (tenant_id, code, name, applies_to, rate_bp, effective_from)
            VALUES (${scopeA.tenantId}, 'TDS-SVC', 'TDS on services 1.5%', 'payable', 150, '2020-01-01')
            RETURNING id`,
      ),
    );
    tdsCode = (tds.rows[0] as { id: string }).id;
  }

  let exemptCode = '';
  let nonCreditableCode = '';
  if (options.withExtraTaxCodes) {
    const extra = await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
            VALUES (${scopeA.tenantId}, 'EXEMPT', 'Exempt', 'exempt', 0, false, '2020-01-01'),
                   (${scopeA.tenantId}, 'VAT13-NC', 'VAT 13% not claimable', 'vat', 1300, false, '2020-01-01')
            RETURNING id, code`,
      ),
    );
    for (const row of extra.rows as { id: string; code: string }[]) {
      if (row.code === 'EXEMPT') exemptCode = row.id;
      else nonCreditableCode = row.id;
    }
  }

  const current: BillsCallerState = {
    userId: '',
    role: 'accountant',
    scope: null,
  };
  const as = (userId: string, role: RoleKey) => {
    current.userId = userId;
    current.role = role;
    current.grants = undefined;
    current.departmentId = null;
  };
  const scopeNow = (): TxScope => current.scope ?? scopeA;
  const principalNow = (): Principal =>
    staffPrincipal({
      userId: current.userId,
      ...scopeNow(),
      roles: [current.role],
      departmentId: current.departmentId ?? null,
      grants: current.grants ?? grantsOf(current.role),
    });
  const caller = {
    current: () => ({
      scope: scopeNow(),
      actor: { kind: 'user' as const, id: current.userId, correlationId },
      principal: principalNow(),
    }),
  };
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      const d = can(principalNow(), action, ref);
      if (!d.allowed) {
        throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
      }
    },
  };
  const notify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  const directory = {
    userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };

  const audit = new AuditService(db);
  as(U.founder, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const adminPublisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  const workflows = options.withMatchExceptionWorkflow
    ? ([
        [VENDOR_BILL_DOCUMENT_TYPE, 'Vendor bill', VENDOR_BILL_WORKFLOW_SPEC],
        [MATCH_EXCEPTION_DOCUMENT_TYPE, 'Match exception', MATCH_EXCEPTION_WORKFLOW_SPEC],
      ] as const)
    : ([[VENDOR_BILL_DOCUMENT_TYPE, 'Vendor bill', VENDOR_BILL_WORKFLOW_SPEC]] as const);
  for (const [key, name, spec] of workflows) {
    await admin.createWorkflow({ key, name, spec });
    await adminPublisher.publish(key, 1, SKIP_LIVE_PUBLISHER_CHECK);
  }
  as(U.acct, 'accountant');

  let panSeq = 0;
  async function createVendor(
    opts: {
      scope?: TxScope;
      namePrefix?: string;
      panBase?: number;
      defaultTds?: string | null;
      alsoInScope?: TxScope;
    } = {},
  ): Promise<string> {
    const scope = opts.scope ?? scopeA;
    const { partyId } = await createParty(appPool, {
      tenantId: scope.tenantId,
      kind: 'vendor',
      organizationId: scope.organizationId,
    });
    const pan = String((opts.panBase ?? 600_000_000) + (panSeq += 1));
    const name = `${opts.namePrefix ?? 'Vendor'} ${partyId.slice(0, 6)}`;
    await withTx(db, scope, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.parties SET legal_name = ${name}, pan_vat_no = ${pan}
            WHERE tenant_id = ${scope.tenantId} AND id = ${partyId}`,
      );
      await tx.execute(
        sql`INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
            VALUES (${partyId}, ${scope.tenantId}, 'approved', ${U.proc}, ${U.mgmt})`,
      );
      if (opts.defaultTds !== undefined) {
        await tx.execute(
          sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active, default_withholding_code_id)
              VALUES (${scope.tenantId}, ${scope.organizationId}, ${partyId}, true, ${opts.defaultTds})`,
        );
      } else {
        await tx.execute(
          sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
              VALUES (${scope.tenantId}, ${scope.organizationId}, ${partyId}, true)`,
        );
      }
    });
    if (opts.alsoInScope) {
      const other = opts.alsoInScope;
      await withTx(db, other, systemActor('test'), (tx) =>
        tx.execute(
          sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
              VALUES (${other.tenantId}, ${other.organizationId}, ${partyId}, true)`,
        ),
      );
    }
    return partyId;
  }

  async function createDoc(vendorId: string, scope: TxScope = scopeA): Promise<string> {
    return withTx(db, scope, systemActor('test'), async (tx) => {
      const { rows } = await tx.execute(
        sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
            VALUES (${scope.tenantId}, ${scope.organizationId}, 'vendor_bill_intake', ${vendorId}) RETURNING id`,
      );
      const documentId = (rows[0] as { id: string }).id;
      await tx.execute(
        sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
              declared_mime, size_bytes, storage_key, status)
            VALUES (${scope.tenantId}, ${scope.organizationId}, ${documentId}, 1, 'invoice.pdf',
                    'application/pdf', 1024, ${`${scope.tenantId}/${randomUUID()}`}, 'clean')`,
      );
      return documentId;
    });
  }

  const versionOf = async (requestId: string, scope: TxScope = scopeA): Promise<number> => {
    const rows = await withTx(
      db,
      scope,
      systemActor('test'),
      (tx) =>
        tx
          .select({ version: approvalRequests.version })
          .from(approvalRequests)
          .where(eq(approvalRequests.id, requestId)),
      READ_ONLY,
    );
    return rows[0]!.version;
  };

  async function approveBill(
    service: VendorBillsService,
    approvals: ApprovalsService,
    billId: string,
    opts: { scope?: TxScope; acct2?: string; fin?: string; restoreAcct?: string } = {},
  ) {
    const scope = opts.scope ?? scopeA;
    const submitted = await service.submit(billId, randomUUID());
    const requestId = submitted.approvalRequestId!;
    as(opts.acct2 ?? U.acct2, 'accountant');
    await approvals.act(
      requestId,
      { action: 'approve', expectedVersion: await versionOf(requestId, scope) },
      randomUUID(),
    );
    as(opts.fin ?? U.fin, 'finance');
    await approvals.act(
      requestId,
      { action: 'approve', expectedVersion: await versionOf(requestId, scope) },
      randomUUID(),
    );
    as(opts.restoreAcct ?? U.acct, 'accountant');
    return submitted;
  }

  return {
    now,
    testDb,
    db,
    appPool,
    ownerPool: ownerHandle?.pool,
    superPool: superHandle?.pool,
    tenant,
    scopeA,
    scopeB,
    U,
    roles,
    deptA,
    vatCode,
    expenseAccountId,
    expenseAccountB,
    tdsCode,
    exemptCode,
    nonCreditableCode,
    current,
    as,
    scopeNow,
    principalNow,
    caller,
    authz,
    notify,
    directory,
    audit,
    createVendor,
    createDoc,
    versionOf,
    approveBill,
    resetCaller: () => {
      vi.clearAllMocks();
      current.scope = null;
      as(U.acct, 'accountant');
    },
    close: async () => {
      await superHandle?.close();
      await appHandle?.close();
      await ownerHandle?.close();
      await testDb?.drop();
    },
  };
}
