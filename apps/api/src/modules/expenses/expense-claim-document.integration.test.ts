// Integration test of the receipts owner policy (P7 unit H14, tests O1 and O2) on a real Postgres with RLS. The
// policy's resource() reads outside any transaction of the caller, so it runs in a request store bound as the HTTP
// pipeline binds it. Real: migrations, bos_app queries, ExpenseClaimsService and its collaborators.
// Run: pnpm --filter @bos/api exec vitest run src/modules/expenses/expense-claim-document.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission, Scope } from '@bos/contracts';
import { createCostCenter, createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { EmployeesCaller } from '../employees/employees.caller';
import { EmployeesService } from '../employees/employees.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { StructureReadService } from '../employees/structure/structure-read.service';
import { ExpenseClaimDocumentPolicy } from './expense-claim-document.policy';
import { ExpenseClaimsService } from './expense-claims.service';
import { ExpensePolicyService } from './expense-policy';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scope: TxScope;
let idpOrgId = '';
let userId = '';
let costCenterId = '';
let travel = '';
let claims: ExpenseClaimsService;
let policy: ExpenseClaimDocumentPolicy;

function principalOf(): Principal {
  const grants: [Permission, Scope][] = [
    ['expense.claim', 'own'],
    ['expense.read', 'own'],
  ];
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map(grants),
  };
}

const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: userId, correlationId: 'test-corr' },
    principal: principalOf(),
  }),
};

/** Runs `fn` as an HTTP request of the employee would: identity and principal bound in a fresh request store. */
function asRequest<T>(fn: () => Promise<T>): Promise<T> {
  const p = principalOf();
  return runWithRequestStore('it-expense-receipts', () => {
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

function exec(query: ReturnType<typeof sql>) {
  return withTx(db, scope, systemActor('test'), (tx) => tx.execute(query));
}

async function attachReceipt(claimId: string): Promise<string> {
  const documentId = randomUUID();
  await exec(
    sql`INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${documentId}, ${scope.tenantId}, ${scope.organizationId}, 'expense_claim', ${claimId})`,
  );
  await exec(
    sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
          declared_mime, size_bytes, storage_key, status)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${documentId}, 1, 'receipt.png',
          'image/png', 68, ${`${scope.tenantId}/${randomUUID()}`}, 'clean')`,
  );
  return documentId;
}

const nprLine = (receiptDocumentIds: string[]) => ({
  expenseDate: '2026-12-07',
  categoryId: travel,
  paymentMethod: 'cash' as const,
  currency: 'NPR' as const,
  amount: '100.00',
  taxAmount: '0',
  receiptDocumentIds,
});

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
  userId = (await createStaffUser(appPool, { ...scope, idpOrgId })).userId;
  await exec(
    sql`INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, employment_type, created_by, user_id)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'E-RCPT', 'Rich Receipts', 'permanent', ${userId}, ${userId})`,
  );
  costCenterId = (await createCostCenter(appPool, scope)).costCenterId;
  travel = randomUUID();
  await exec(
    sql`WITH account AS (
          INSERT INTO app.expense_accounts (tenant_id, organization_id, code, name, status)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'EX-RCPT', 'Travel account', 'active')
          RETURNING id)
        INSERT INTO app.expense_categories (id, tenant_id, organization_id, name, expense_account_id, created_by)
        SELECT ${travel}, ${scope.tenantId}, ${scope.organizationId}, 'Travel', account.id, ${userId}
        FROM account`,
  );

  const audit = new AuditService(db);
  const employeesCaller = new EmployeesCaller();
  const unused = {} as never;
  claims = new ExpenseClaimsService(
    db,
    caller,
    new EmployeesService(
      db,
      employeesCaller,
      audit,
      new StructureReadService(db, employeesCaller, new ReportingLineService()),
    ),
    new MoneyService(db, new SettingsService(db)),
    new NumberingService(),
    new DocumentsService(db, unused, unused, unused, unused, audit),
    new ExpensePolicyService(db),
    { submitForApproval: vi.fn(() => Promise.resolve(null as unknown as string)) } as never,
    { get: vi.fn(), cancel: vi.fn() } as never,
    new ReportingLineService(),
    { statusForClaims: vi.fn(() => Promise.resolve(new Map())) } as never,
    () => new Date('2026-12-07T06:00:00Z'),
  );
  policy = new ExpenseClaimDocumentPolicy(db, claims);
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('receipts of an expense claim', () => {
  it('O1 receipts attach to a draft of my own claim only', async () => {
    const draft = await claims.create({ purpose: 'Draft claim', costCenterId });
    const toSubmit = await claims.create({ purpose: 'Submitted claim', costCenterId });
    const receipt = await attachReceipt(toSubmit.id);
    const saved = await claims.putLines(toSubmit.id, {
      expectedVersion: toSubmit.version,
      lines: [nprLine([receipt])],
    });
    await claims.submit(toSubmit.id, { expectedVersion: saved.version }, randomUUID());

    const ref = await asRequest(() => policy.resource(scope, draft.id));
    expect(ref).toEqual({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerUserId: userId,
    });
    expect(await asRequest(() => policy.resource(scope, randomUUID()))).toBeNull();

    expect(await asRequest(() => policy.canAttach(scope, draft.id))).toBe(true);
    expect(await asRequest(() => policy.canAttach(scope, toSubmit.id))).toBe(false);
    expect(await asRequest(() => policy.canAttach(scope, randomUUID()))).toBe(false);
    // Inside the kernel's upload transaction, with the row lock.
    expect(
      await withTx(db, scope, systemActor('test'), (tx) => policy.canAttach(scope, draft.id, tx)),
    ).toBe(true);
    expect(await policy.allowsSystemActor()).toBe(false);
    expect(policy.readPermissionOnly).toBe(true);
  });

  it('O2 receipts of another claim are refused on save', async () => {
    const c1 = await claims.create({ purpose: 'Claim one', costCenterId });
    const c2 = await claims.create({ purpose: 'Claim two', costCenterId });
    const ofC2 = await attachReceipt(c2.id);
    let refused: { status: number; body: unknown } | undefined;
    try {
      await claims.putLines(c1.id, { expectedVersion: c1.version, lines: [nprLine([ofC2])] });
    } catch (error) {
      if (error instanceof HttpException)
        refused = { status: error.getStatus(), body: error.getResponse() };
      else throw error;
    }
    expect(refused).toEqual({
      status: 400,
      body: { code: 'bad_request', message: 'A receipt does not belong to this claim.' },
    });
  });
});

it.skip('Management and Finance can upload receipts to their own claims (lead follow-up: documents.upload own in peopleSelfServiceGrants)', () => {
  // H14 lead ruling: the self-service grant lands in a separate wire.
});
