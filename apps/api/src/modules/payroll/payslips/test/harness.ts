import { randomUUID } from 'node:crypto';

import { ErrorBodySchema, type Permission, type RoleKey, type Scope } from '@bos/contracts';
import {
  createDb,
  createStaffUser,
  createTenantWithEntity,
  type DbHandle,
  type FixturePool,
} from '@bos/db';
import { createTestDatabase, inFixtureTx, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { vi } from 'vitest';

import type { Principal } from '../../../../platform/authz/principal';
import type { Db } from '../../../../platform/db/db.module';
import type { TxScope } from '../../../../platform/db/tx';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { SignedLinks } from '../../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../../platform/documents/storage.adapter';
import { MemoryLinkStore } from '../../../../testing/test/memory-link-store';
import { grantsOf, staffPrincipal } from '../../../../testing/test/principal';
import { drizzlePayslipHeadLoader, PayslipDocumentOwnerPolicy } from '../payslip-owner.policy';

export const PAYSLIP_TEST_SECRET = 'an-integration-test-secret-of-32-plus-chars';
export const PAYSLIP_TEST_PERIOD = 'Shrawan 2082';
export const PAYSLIP_TEST_PERIOD_END = '2026-08-16';
export const PAYSLIP_TEST_PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  Buffer.alloc(200, 0x20),
]);

export interface PayslipTestUser {
  id: string;
  role: RoleKey;
  scope: TxScope;
  grants: Map<Permission, Scope>;
}

export interface PayslipCompanyFixture {
  scope: TxScope;
  users: {
    founder1: PayslipTestUser;
    founder2: PayslipTestUser;
    finance1: PayslipTestUser;
    finance2: PayslipTestUser;
    clerk1: PayslipTestUser;
    empA: PayslipTestUser;
    empC: PayslipTestUser;
    noEmp: PayslipTestUser;
    runReader: PayslipTestUser;
  };
  employees: { a: string; b: string; c: string; d: string };
  payslips: { a: string; b: string; c: string; otherRun?: string };
  runId: string;
  fiscalPeriodId: string;
  registerId: string;
  periodName: string;
}

export interface SeedPayslipCompanyOptions {
  books: 'live' | 'trial' | 'none';
  example?: boolean;
  trialRun?: boolean;
  periodName?: string;
  publishAC?: boolean;
  withOtherRun?: boolean;
  withSsfEr?: boolean;
}

export const payslipErrorOf = (body: unknown) => ErrorBodySchema.parse(body).error;

export function createPayslipCallerState() {
  const current: { user: PayslipTestUser } = { user: undefined as never };
  const principalNow = (): Principal =>
    staffPrincipal({
      userId: current.user.id,
      tenantId: current.user.scope.tenantId,
      organizationId: current.user.scope.organizationId,
      roles: [current.user.role],
      grants: current.user.grants,
    });
  const caller = {
    current: () => ({
      scope: current.user.scope,
      actor: { kind: 'user' as const, id: current.user.id, correlationId: 'test-corr' },
      principal: principalNow(),
    }),
  };
  const as = (user: PayslipTestUser): void => {
    current.user = user;
  };
  return { current, principalNow, caller, as };
}

export function createPayslipDocumentsService(
  db: Db,
  storageRoot: string,
  mode: 'api' | 'worker',
  queue: Queue = { add: vi.fn() } as unknown as Queue,
): DocumentsService {
  const docs = new DocumentsService(
    db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(PAYSLIP_TEST_SECRET, new MemoryLinkStore(), () => Date.now()),
    queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  docs.registerOwner(new PayslipDocumentOwnerPolicy(drizzlePayslipHeadLoader(db), mode));
  return docs;
}

export async function createPayslipsDbHarness() {
  const testDb: TestDatabase = await createTestDatabase();
  const ownerHandle: DbHandle = createDb(testDb.ownerUrl, { max: 4 });
  const appHandle: DbHandle = createDb(testDb.appNoRlsUrl, { max: 8 });
  const ownerPool = ownerHandle.pool;
  const appPool = appHandle.pool;
  const db = appHandle.db as unknown as Db;
  const ownerDb = ownerHandle.db as unknown as Db;

  return {
    testDb,
    ownerPool,
    appPool,
    db,
    ownerDb,
    close: async () => {
      await appHandle.close();
      await ownerHandle.close();
      await testDb.drop();
    },
  };
}

export async function seedPayslipCompany(
  appPool: FixturePool,
  ownerPool: FixturePool,
  emails: Map<string, string>,
  options: SeedPayslipCompanyOptions,
): Promise<PayslipCompanyFixture> {
  const tenant = await createTenantWithEntity(appPool);
  const scope: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const makeUser = async (role: RoleKey, grants = grantsOf(role)): Promise<PayslipTestUser> => {
    const { userId } = await createStaffUser(appPool, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      idpOrgId: tenant.idpOrgId,
      roleKeys: [role],
    });
    emails.set(userId, `${role}-${userId.slice(0, 8)}@example.com`);
    return { id: userId, role, scope, grants };
  };
  const empGrants = grantsOf('sales');
  empGrants.set('payroll.payslip.read', 'own');
  const clerkGrants = grantsOf('sales');
  clerkGrants.delete('payroll.payslip.read');
  const runReaderGrants = new Map<Permission, Scope>([['payroll.run.read', 'all']]);
  const users = {
    founder1: await makeUser('founder'),
    founder2: await makeUser('founder'),
    finance1: await makeUser('finance'),
    finance2: await makeUser('finance'),
    clerk1: await makeUser('sales', clerkGrants),
    empA: await makeUser('sales', empGrants),
    empC: await makeUser('sales', empGrants),
    noEmp: await makeUser('sales', empGrants),
    runReader: await makeUser('finance', runReaderGrants),
  };
  const periodName = options.periodName ?? PAYSLIP_TEST_PERIOD;
  const ids = await inFixtureTx(ownerPool, scope, async (c) => {
    const q = async <T extends Record<string, unknown>>(text: string, values: unknown[]) =>
      (await c.query<T>(text, values)).rows[0]!;
    let signoffId: string | null = null;
    if (!options.example) {
      const doc = await q<{ id: string }>(
        `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id, created_by)
         VALUES ($1, $2, 'adviser_signoff', $3, $4) RETURNING id`,
        [scope.tenantId, scope.organizationId, randomUUID(), users.founder1.id],
      );
      signoffId = (
        await q<{ id: string }>(
          `INSERT INTO app.adviser_signoffs
             (tenant_id, organization_id, area, adviser_name, signed_on, document_id, recorded_by)
           VALUES ($1, $2, 'payroll', 'Test Adviser', '2026-07-01', $3, $4) RETURNING id`,
          [scope.tenantId, scope.organizationId, doc.id, users.founder1.id],
        )
      ).id;
    }
    if (options.books === 'live') {
      await c.query(
        `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, books_start_date)
         VALUES ($1, $2, 'live', now(), $3, '2026-07-17')`,
        [scope.tenantId, scope.organizationId, users.founder1.id],
      );
    } else if (options.books === 'trial') {
      await c.query(
        `INSERT INTO app.gl_books (tenant_id, organization_id, state, trial_started_at, trial_started_by)
         VALUES ($1, $2, 'trial', now(), $3)`,
        [scope.tenantId, scope.organizationId, users.founder1.id],
      );
    }
    const fy = await q<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const fp = await q<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, 1, 2083, 1, $4, '2026-07-17', $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, fy.id, periodName, PAYSLIP_TEST_PERIOD_END],
    );
    const ap = await q<{ id: string }>(
      `INSERT INTO app.attendance_periods
         (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
       VALUES ($1, $2, '2026-07-17', $3, 2083, 1, 'locked', now(), $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, PAYSLIP_TEST_PERIOD_END, users.finance1.id],
    );
    const reg = await q<{ id: string }>(
      `INSERT INTO app.payroll_input_registers
         (tenant_id, organization_id, period_id, status, locked_at, locked_by, source_digest, built_by)
       VALUES ($1, $2, $3, 'locked', now(), $4, 'digest', $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, ap.id, users.finance1.id],
    );
    const run = await q<{ id: string }>(
      `INSERT INTO app.payroll_runs
         (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
          input_register_id, input_register_version, status, prepared_by, locked_at, version)
       VALUES ($1, $2, $3, 1, 'regular', $4, $5, 1, 'locked', $6, now(), 3) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        fp.id,
        options.trialRun === true,
        reg.id,
        users.finance1.id,
      ],
    );
    const component = async (code: string, name: string, kind: string, sort: number) => {
      const comp = await q<{ id: string }>(
        `INSERT INTO app.payroll_components (tenant_id, organization_id, code, name, kind, calc, sort)
         VALUES ($1, $2, $3, $4, $5, 'fixed', $6) RETURNING id`,
        [scope.tenantId, scope.organizationId, code, name, kind, sort],
      );
      const version = await q<{ id: string }>(
        `INSERT INTO app.payroll_component_versions
           (tenant_id, organization_id, component_id, effective_from, is_example, signoff_id, created_by)
         VALUES ($1, $2, $3, '2026-01-01', $4, $5, $6) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          comp.id,
          options.example === true,
          signoffId,
          users.founder1.id,
        ],
      );
      return { compId: comp.id, versionId: version.id };
    };
    const basic = await component('BASIC', 'Basic salary', 'earning', 10);
    const tax = await component('TAX', 'Tax', 'deduction', 20);
    if (options.withSsfEr) {
      await component('SSF_ER', 'SSF_ER', 'employer_contribution', 30);
    }
    const employee = async (no: string, name: string, userId: string | null) =>
      (
        await q<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status, user_id, created_by)
           VALUES ($1, $2, $3, $4, 'active', $5, $6) RETURNING id`,
          [scope.tenantId, scope.organizationId, no, name, userId, users.founder1.id],
        )
      ).id;
    const employees = {
      a: await employee('E-001', 'Alpha Rao', users.empA.id),
      b: await employee('E-002', 'Beta Shah', null),
      c: await employee('E-003', 'Gamma Lama', users.empC.id),
      d: await employee('E-004', 'Delta Rai', null),
    };
    const payslip = async (
      runId: string,
      employeeId: string,
      gross: string,
      deductions: string,
      net: string,
      status: 'final' | 'published' = 'final',
    ) => {
      const p = await q<{ id: string }>(
        `INSERT INTO app.payslips
           (tenant_id, organization_id, run_id, employee_id, gross, deductions, net, status,
            published_at, published_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          runId,
          employeeId,
          gross,
          deductions,
          net,
          status,
          status === 'published' ? new Date().toISOString() : null,
          status === 'published' ? users.founder2.id : null,
        ],
      );
      await c.query(
        `INSERT INTO app.payslip_lines
           (tenant_id, organization_id, payslip_id, component_id, component_version_id, inputs, amount)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6), ($1, $2, $3, $7, $8, '{}'::jsonb, $9)`,
        [
          scope.tenantId,
          scope.organizationId,
          p.id,
          basic.compId,
          basic.versionId,
          gross,
          tax.compId,
          tax.versionId,
          deductions,
        ],
      );
      return p.id;
    };
    const statusAC = options.publishAC ? 'published' : 'final';
    const aId = await payslip(run.id, employees.a, '50000.00', '5000.00', '45000.00', statusAC);
    const bId = await payslip(run.id, employees.b, '40000.00', '4000.00', '36000.00', 'final');
    const cId = await payslip(run.id, employees.c, '30000.00', '3000.00', '27000.00', statusAC);
    let otherRun: string | undefined;
    if (options.withOtherRun) {
      const run2 = await q<{ id: string }>(
        `INSERT INTO app.payroll_runs
           (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
            input_register_id, input_register_version, status, prepared_by, locked_at, version)
         VALUES ($1, $2, $3, 1, 'off_cycle', false, $4, 1, 'locked', $5, now(), 1) RETURNING id`,
        [scope.tenantId, scope.organizationId, fp.id, reg.id, users.finance1.id],
      );
      otherRun = await payslip(run2.id, employees.a, '51000.00', '5100.00', '45900.00');
    }
    return {
      runId: run.id,
      a: aId,
      b: bId,
      c: cId,
      otherRun,
      fiscalPeriodId: fp.id,
      registerId: reg.id,
      employees,
    };
  });
  return {
    scope,
    users,
    employees: ids.employees,
    payslips: {
      a: ids.a,
      b: ids.b,
      c: ids.c,
      ...(ids.otherRun === undefined ? {} : { otherRun: ids.otherRun }),
    },
    runId: ids.runId,
    fiscalPeriodId: ids.fiscalPeriodId,
    registerId: ids.registerId,
    periodName,
  };
}
