// Integration tests of payroll runs (P7 unit F30; tests I1 to I12, P1, L1, L2) on real Postgres. Real: migrations,
// bos_app queries with explicit scope, controller over HTTP, real ApprovalsService/LedgerService/AuditService,
// PayrollCalculator and PayrollRunsService. Faked: request user, authz guard via real can(), the approval channel
// directory/notify port, the People inputs port (FakeInputsPort) and the BullMQ queue.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/runs/payroll-runs.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ErrorBodySchema,
  PAYROLL_RUN_DOCUMENT_TYPE,
  PayrollExceptionDtoSchema,
  PayrollRunDetailDtoSchema,
  PayrollRunDtoSchema,
  PayslipDetailDtoSchema,
  PayslipRowDtoSchema,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  ConflictException,
  ForbiddenException,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PAYROLL_RUN_WORKFLOW_SPEC } from '../../../../../../tools/seed-zitadel/src/workflow-specs';
import { configureApp } from '../../../app.setup';
import { AuditService } from '../../../platform/audit/audit.service';
import { can, type DenyReason } from '../../../platform/authz/can';
import { CAN_KEY } from '../../../platform/authz/decorators';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';
import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { LedgerService } from '../../ledger/ledger.service';
import { PayrollError } from '../config/payroll-components.service';
import { PayrollLockedCheck } from '../config/payroll-locked-check';
import type { LockedRegister, LockedRegisterLine } from '../../payroll-inputs/payroll-inputs.port';
import { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import { PayrollCalculator } from './payroll-calculator';
import { PayrollRunsCaller, type PayrollRunsCallerInfo } from './payroll-runs.caller';
import { PayrollRunsController } from './payroll-runs.controller';
import { PayrollRunsModule } from './payroll-runs.module';
import { PayrollRunsService } from './payroll-runs.service';
import { PAYROLL_CALCULATE_JOB, payrollCalculateJobId } from './payroll.constants';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

const now = new Date('2026-12-16T06:00:00Z');
const AMOUNTS = { aBasic: '50000.00', aTax: '5000.00', aNet: '45000.00', cBasic: '30000.00' };

interface User {
  id: string;
  role: RoleKey;
  scope: TxScope;
  grants: Map<Permission, Scope>;
}

const grantsOf = (role: RoleKey): Map<Permission, Scope> =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

const payrollGrants = (role: RoleKey): Map<Permission, Scope> => {
  const grants = grantsOf(role);
  grants.set('payroll.run.read', 'all');
  grants.set('payroll.run.prepare', 'all');
  return grants;
};

const line = (
  employeeId: string,
  kind = 'period_days',
  quantity = '30.00',
): LockedRegisterLine => ({
  id: randomUUID(),
  employeeId,
  kind,
  unit: 'days',
  quantity,
  amountNpr: null,
  sourceType: 'attendance_period',
  sourceId: null,
  note: null,
});

class FakeInputsPort {
  calls: string[] = [];
  markConsumedCalls: {
    tx: unknown;
    registerId: string;
    financeRefId: string;
  }[] = [];
  nullReturn = false;
  private readonly byKey = new Map<string, LockedRegister>();

  key(scope: TxScope, periodStart: string, periodEnd: string): string {
    return `${scope.tenantId}:${scope.organizationId}:${periodStart}:${periodEnd}`;
  }

  setRegister(
    scope: TxScope,
    periodStart: string,
    periodEnd: string,
    registerId: string,
    lines: LockedRegisterLine[],
    consumedRefId: string | null = null,
  ): LockedRegister {
    const register: LockedRegister = {
      id: registerId,
      periodId: randomUUID(),
      periodStart,
      periodEnd,
      bsYear: 2083,
      bsMonth: 1,
      versionNo: 1,
      lockedAt: now,
      sourceDigest: 'digest',
      consumedRefId,
      lines,
      exceptions: [],
    };
    this.byKey.set(this.key(scope, periodStart, periodEnd), register);
    return register;
  }

  getLockedRegister(
    _tx: unknown,
    scope: TxScope,
    periodStart: string,
    periodEnd: string,
  ): Promise<LockedRegister | null> {
    this.calls.push('getLockedRegister');
    if (this.nullReturn) return Promise.resolve(null);
    return Promise.resolve(this.byKey.get(this.key(scope, periodStart, periodEnd)) ?? null);
  }

  markConsumed(
    tx: unknown,
    scope: TxScope,
    registerId: string,
    financeRefId: string,
  ): Promise<void> {
    this.calls.push('markConsumed');
    this.markConsumedCalls.push({ tx, registerId, financeRefId });
    const register = [...this.byKey.values()].find((row) => row.id === registerId);
    if (register === undefined) throw new Error('fake inputs: register not found');
    if (register.consumedRefId === null) {
      register.consumedRefId = financeRefId;
      return Promise.resolve();
    }
    if (register.consumedRefId === financeRefId) return Promise.resolve();
    throw new ConflictException({
      code: 'register_consumed',
      message: 'The payroll inputs of this month were already used by a locked run',
    });
  }

  markRecovered(): Promise<void> {
    return Promise.resolve();
  }

  voidScope(_scope: TxScope): void {}
}

type MonthKey = 'M' | 'M2' | 'M3' | 'M4' | 'M5' | 'M7';

interface Month {
  name: string;
  startDate: string;
  endDate: string;
  periodNo: number;
  periodId: string;
  registerId: string;
}

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let app: INestApplication;
let baseUrl: string;
let audit: AuditService;
let ledger: LedgerService;
let approvals: ApprovalsService;
let fakeInputs: FakeInputsPort;
let calculator: PayrollCalculator;
let runs: PayrollRunsService;
let queueAdd: ReturnType<typeof vi.fn>;
let queueGetJob: ReturnType<typeof vi.fn>;
let lockedDates: PayrollLockedCheck;

let scopeA: TxScope;
let scopeB: TxScope;
let scopeC: TxScope;
let usersA: {
  founder1: User;
  founder2: User;
  finance1: User;
  finance2: User;
  clerk1: User;
};
let financeB: User;
let financeC1: User;
let financeC2: User;
let founderC: User;
let employeesA: { a: string; b: string; c: string };
let componentsA: { basic: string; tax: string; taxVersion: string; ssfEr: string };
let salaryStructureA: string;
let months: Record<MonthKey, Month>;
let monthB: Month;
let monthC: Month;
let wageEmployee: string;

const current: { user: User } = { user: undefined as never };
const rolesByOrg = new Map<string, Partial<Record<RoleKey, string[]>>>();

const principalNow = (): Principal => ({
  userId: current.user.id,
  zitadelUserId: `z-${current.user.id}`,
  tenantId: current.user.scope.tenantId,
  organizationId: current.user.scope.organizationId,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [current.user.role],
  departmentId: null,
  status: 'active',
  grants: current.user.grants,
});

const caller = {
  current: (): PayrollRunsCallerInfo => ({
    scope: current.user.scope,
    actor: { kind: 'user', id: current.user.id, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};

const directory = {
  userIdsWithRole: vi.fn((scope: TxScope, role: RoleKey) =>
    Promise.resolve(rolesByOrg.get(scope.organizationId)?.[role] ?? []),
  ),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const fakeNotify = {
  notifyUser: () => Promise.resolve(undefined),
  notifyRole: () => Promise.resolve(undefined),
};

const as = (user: User): void => {
  current.user = user;
};

const errorOf = (body: unknown) => ErrorBodySchema.parse(body).error;

async function inTx<T>(
  pool: Pool,
  scope: TxScope,
  fn: (client: import('pg').PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'user'],
      ['bos.actor_id', usersA?.finance1?.id ?? '00000000-0000-4000-8000-000000000001'],
      ['bos.correlation_id', `payroll-runs-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ] as const) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function makeUser(
  tenant: { tenantId: string; idpOrgId: string },
  scope: TxScope,
  role: RoleKey,
  grants: Map<Permission, Scope>,
): Promise<User> {
  const { userId } = await createStaffUser(appPool, {
    tenantId: tenant.tenantId,
    organizationId: scope.organizationId,
    idpOrgId: tenant.idpOrgId,
    roleKeys: [role],
  });
  return { id: userId, role, scope, grants };
}

async function makeEntity(tenantId: string): Promise<TxScope> {
  const id = randomUUID();
  const scope = { tenantId, organizationId: id };
  await inTx(appPool, scope, (c) =>
    c.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
       VALUES ($1, $2, $1, $3, $3, $3, false)`,
      [id, tenantId, `E-${id}`],
    ),
  );
  return scope;
}

async function ensureFiscalYear(scope: TxScope, userId: string): Promise<string> {
  const rows = await inTx(appPool, scope, (c) =>
    c.query<{ id: string }>(
      `SELECT id FROM app.fiscal_years WHERE tenant_id = $1 AND organization_id = $2 LIMIT 1`,
      [scope.tenantId, scope.organizationId],
    ),
  );
  if (rows.rows[0] !== undefined) return rows.rows[0].id;
  const inserted = await inTx(appPool, scope, (c) =>
    c.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date, created_by)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16', $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, userId],
    ),
  );
  return inserted.rows[0]!.id;
}

async function setBooks(scope: TxScope, state: 'trial' | 'live', userId: string): Promise<void> {
  await inTx(appPool, scope, async (c) => {
    if (state === 'live') {
      await c.query(
        `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, books_start_date)
         VALUES ($1, $2, 'live', now(), $3, '2026-07-17')
         ON CONFLICT (tenant_id, organization_id) DO UPDATE
           SET state = 'live', opened_at = COALESCE(app.gl_books.opened_at, now()),
               opened_by = COALESCE(app.gl_books.opened_by, EXCLUDED.opened_by)`,
        [scope.tenantId, scope.organizationId, userId],
      );
    } else {
      await c.query(
        `INSERT INTO app.gl_books (tenant_id, organization_id, state, trial_started_at, trial_started_by)
         VALUES ($1, $2, 'trial', now(), $3)
         ON CONFLICT (tenant_id, organization_id) DO UPDATE
           SET state = 'trial', trial_started_at = COALESCE(app.gl_books.trial_started_at, now())`,
        [scope.tenantId, scope.organizationId, userId],
      );
    }
  });
}

async function seedMonth(
  scope: TxScope,
  user: User,
  cfg: { name: string; startDate: string; endDate: string; periodNo: number },
  consumedRefId: string | null = null,
): Promise<{ periodId: string; registerId: string }> {
  const fiscalYearId = await ensureFiscalYear(scope, user.id);
  return await inTx(appPool, scope, async (c) => {
    const fp = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, $4, 2083, $4, $5, $6, $7) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        fiscalYearId,
        cfg.periodNo,
        cfg.name,
        cfg.startDate,
        cfg.endDate,
      ],
    );
    const ap = await c.query<{ id: string }>(
      `INSERT INTO app.attendance_periods
         (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
       VALUES ($1, $2, $3, $4, 2083, $5, 'locked', now(), $6) RETURNING id`,
      [scope.tenantId, scope.organizationId, cfg.startDate, cfg.endDate, cfg.periodNo, user.id],
    );
    const reg = await c.query<{ id: string }>(
      `INSERT INTO app.payroll_input_registers
         (tenant_id, organization_id, period_id, status, locked_at, locked_by, source_digest,
          consumed_ref_id, consumed_at, built_by)
       VALUES ($1, $2, $3, 'locked', now(), $4, 'digest', $5, $6, $4) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        ap.rows[0]!.id,
        user.id,
        consumedRefId,
        consumedRefId === null ? null : now.toISOString(),
      ],
    );
    return { periodId: fp.rows[0]!.id, registerId: reg.rows[0]!.id };
  });
}

async function publishPayrollWorkflow(founder: User): Promise<void> {
  as(founder);
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  await admin.createWorkflow({
    key: PAYROLL_RUN_DOCUMENT_TYPE,
    name: 'Payroll run',
    spec: PAYROLL_RUN_WORKFLOW_SPEC,
  });
  await publisher.publish(PAYROLL_RUN_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
}

async function seedComponents(scope: TxScope, userId: string, isExample: boolean) {
  return await inTx(appPool, scope, async (c) => {
    const comp = async (code: string, kind: string, calc: string, sort: number) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_components (tenant_id, organization_id, code, name, kind, calc, sort)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [scope.tenantId, scope.organizationId, code, code, kind, calc, sort],
      );
      return r.rows[0]!.id;
    };
    const version = async (
      componentId: string,
      formula: string | null,
      example: boolean,
      effectiveFrom = '2026-01-01',
    ) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_component_versions
           (tenant_id, organization_id, component_id, effective_from, formula, params, is_example, created_by)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6, $7) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          componentId,
          effectiveFrom,
          formula,
          example,
          userId,
        ],
      );
      return r.rows[0]!.id;
    };
    const basic = await comp('BASIC', 'earning', 'fixed', 10);
    const basicVersion = await version(basic, null, isExample);
    const tax = await comp('TAX', 'deduction', 'formula', 20);
    const taxVersion = await version(tax, 'BASIC * 0.1', isExample);
    const ssfEr = await comp('SSF_ER', 'employer_contribution', 'formula', 30);
    const ssfErVersion = await version(ssfEr, 'BASIC * 0.2', isExample);
    return { basic, basicVersion, tax, taxVersion, ssfEr, ssfErVersion };
  });
}

async function newEmployee(scope: TxScope, no: string, name: string): Promise<string> {
  const r = await inTx(appPool, scope, (c) =>
    c.query<{ id: string }>(
      `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status)
       VALUES ($1, $2, $3, $4, 'active') RETURNING id`,
      [scope.tenantId, scope.organizationId, no, name],
    ),
  );
  return r.rows[0]!.id;
}

async function calcDirect(runId: string, scope = scopeA, actorUser: User = usersA.finance1) {
  return withTx(
    db,
    scope,
    {
      kind: 'user',
      id: actorUser.id,
      correlationId: `calc-${randomUUID()}`,
    },
    (tx) => calculator.calculate(tx, scope, runId),
  );
}

async function createRunRequest(user: User, body: Record<string, unknown>, key = randomUUID()) {
  as(user);
  return request(baseUrl).post('/v1/payroll/runs').set('Idempotency-Key', key).send(body);
}

async function postRun(
  user: User,
  path: string,
  body: Record<string, unknown>,
  key = randomUUID(),
) {
  as(user);
  return request(baseUrl).post(path).set('Idempotency-Key', key).send(body);
}

async function getRun(user: User, id: string) {
  as(user);
  return request(baseUrl).get(`/v1/payroll/runs/${id}`);
}

async function runRow(id: string): Promise<{
  status: string;
  version: number;
  approval_request_id: string | null;
  locked_at: Date | null;
  run_version: number;
  input_register_id: string;
  prepared_by: string;
  is_trial: boolean;
}> {
  const { rows } = await ownerPool.query<{
    status: string;
    version: number;
    approval_request_id: string | null;
    locked_at: Date | null;
    run_version: number;
    input_register_id: string;
    prepared_by: string;
    is_trial: boolean;
  }>(
    `SELECT status, version, approval_request_id, locked_at, run_version, input_register_id,
            prepared_by, is_trial
       FROM app.payroll_runs WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function actOn(
  user: User,
  requestId: string,
  action: 'approve' | 'return' | 'reject',
  comment?: string,
): Promise<unknown> {
  const { rows } = await ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  const saved = current.user;
  as(user);
  try {
    return await approvals.act(
      requestId,
      {
        action,
        expectedVersion: rows[0]!.version,
        ...(comment === undefined ? {} : { comment }),
      },
      randomUUID(),
    );
  } finally {
    current.user = saved;
  }
}

let runMainId = '';
let runTrialId = '';
let runStaleId = '';
let runStaleRequestId = '';
let runV2Id = '';
let lockedEventId = '';
let runBId = '';
let payslipIdForRead = '';

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 12 });
  db = drizzle({ client: appPool });
  audit = new AuditService(db);
  ledger = new LedgerService();

  const tenantA = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenantA.tenantId, organizationId: tenantA.organizationId };
  const tenantInfo = { tenantId: tenantA.tenantId, idpOrgId: tenantA.idpOrgId };
  scopeB = await makeEntity(tenantA.tenantId);
  scopeC = await makeEntity(tenantA.tenantId);

  usersA = {
    founder1: await makeUser(tenantInfo, scopeA, 'founder', grantsOf('founder')),
    founder2: await makeUser(tenantInfo, scopeA, 'founder', grantsOf('founder')),
    finance1: await makeUser(tenantInfo, scopeA, 'finance', payrollGrants('finance')),
    finance2: await makeUser(tenantInfo, scopeA, 'finance', payrollGrants('finance')),
    clerk1: await makeUser(tenantInfo, scopeA, 'sales', grantsOf('sales')),
  };
  financeB = await makeUser(tenantInfo, scopeB, 'finance', payrollGrants('finance'));
  financeC1 = await makeUser(tenantInfo, scopeC, 'finance', payrollGrants('finance'));
  financeC2 = await makeUser(tenantInfo, scopeC, 'finance', payrollGrants('finance'));
  founderC = await makeUser(tenantInfo, scopeC, 'founder', grantsOf('founder'));
  rolesByOrg.set(scopeA.organizationId, {
    founder: [usersA.founder1.id, usersA.founder2.id],
    finance: [usersA.finance1.id, usersA.finance2.id],
    sales: [usersA.clerk1.id],
  });
  rolesByOrg.set(scopeB.organizationId, { finance: [financeB.id] });
  rolesByOrg.set(scopeC.organizationId, {
    finance: [financeC1.id, financeC2.id],
    founder: [founderC.id],
  });

  await setBooks(scopeA, 'live', usersA.founder1.id);
  await setBooks(scopeB, 'trial', financeB.id);
  await setBooks(scopeC, 'trial', financeC1.id);

  const monthDefs: Record<
    MonthKey,
    { name: string; startDate: string; endDate: string; periodNo: number }
  > = {
    M: { name: 'Month M', startDate: '2026-12-01', endDate: '2026-12-31', periodNo: 1 },
    M2: { name: 'Month M2', startDate: '2027-01-01', endDate: '2027-01-31', periodNo: 2 },
    M3: { name: 'Month M3', startDate: '2027-02-01', endDate: '2027-02-28', periodNo: 3 },
    M4: { name: 'Month M4', startDate: '2027-03-01', endDate: '2027-03-31', periodNo: 4 },
    M5: { name: 'Month M5', startDate: '2027-04-01', endDate: '2027-04-30', periodNo: 5 },
    M7: { name: 'Month M7', startDate: '2027-05-01', endDate: '2027-05-31', periodNo: 6 },
  };
  const consumedRef = randomUUID();
  months = {} as Record<MonthKey, Month>;
  for (const key of Object.keys(monthDefs) as MonthKey[]) {
    const def = monthDefs[key];
    const seeded = await seedMonth(scopeA, usersA.finance1, def, key === 'M2' ? consumedRef : null);
    months[key] = { ...def, ...seeded };
  }
  const mB = await seedMonth(scopeB, financeB, {
    name: 'Month M',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    periodNo: 1,
  });
  monthB = {
    name: 'Month M',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    periodNo: 1,
    ...mB,
  };
  const mC = await seedMonth(scopeC, financeC1, {
    name: 'Month M',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    periodNo: 1,
  });
  monthC = {
    name: 'Month M',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    periodNo: 1,
    ...mC,
  };

  employeesA = {
    a: await newEmployee(scopeA, 'E-001', 'Alpha Rao'),
    b: await newEmployee(scopeA, 'E-002', 'Beta Shah'),
    c: await newEmployee(scopeA, 'E-003', 'Gamma Lama'),
  };
  await inTx(appPool, scopeA, (c) =>
    c.query(
      `INSERT INTO app.employee_bank_accounts
         (tenant_id, organization_id, employee_id, bank_name, account_name, account_number_enc, last4,
          is_primary, status, created_by)
       VALUES ($1, $2, $3, 'Bank', 'Alpha Rao', '\\x01'::bytea, '1234', true, 'active', $4)`,
      [scopeA.tenantId, scopeA.organizationId, employeesA.a, usersA.finance1.id],
    ),
  );
  const seededComponents = await seedComponents(scopeA, usersA.founder1.id, false);
  componentsA = {
    basic: seededComponents.basic,
    tax: seededComponents.tax,
    taxVersion: seededComponents.taxVersion,
    ssfEr: seededComponents.ssfEr,
  };
  await inTx(appPool, scopeA, async (c) => {
    const structure = await c.query<{ id: string }>(
      `INSERT INTO app.salary_structures (tenant_id, organization_id, name, components)
       VALUES ($1, $2, 'Staff A', $3::jsonb) RETURNING id`,
      [
        scopeA.tenantId,
        scopeA.organizationId,
        JSON.stringify([{ componentId: componentsA.basic }]),
      ],
    );
    salaryStructureA = structure.rows[0]!.id;
    const salary = async (employeeId: string, amount: string) => {
      await c.query(
        `INSERT INTO app.employee_salaries
           (tenant_id, organization_id, employee_id, effective_from, structure_id, amounts, status, requested_by)
         VALUES ($1, $2, $3, '2026-01-01', $4, $5::jsonb, 'active', $6)`,
        [
          scopeA.tenantId,
          scopeA.organizationId,
          employeeId,
          salaryStructureA,
          JSON.stringify([{ componentId: componentsA.basic, amount }]),
          usersA.finance1.id,
        ],
      );
    };
    await salary(employeesA.a, AMOUNTS.aBasic);
    await salary(employeesA.c, AMOUNTS.cBasic);
  });

  // Entity C: an employee with an example component, so a trial run has an EXAMPLE_CONFIG warning.
  const compC = await seedComponents(scopeC, founderC.id, true);
  wageEmployee = await newEmployee(scopeC, 'C-001', 'Trial Person');
  await inTx(appPool, scopeC, async (c) => {
    const structure = await c.query<{ id: string }>(
      `INSERT INTO app.salary_structures (tenant_id, organization_id, name, components)
       VALUES ($1, $2, 'Trial Structure', $3::jsonb) RETURNING id`,
      [scopeC.tenantId, scopeC.organizationId, JSON.stringify([{ componentId: compC.basic }])],
    );
    await c.query(
      `INSERT INTO app.employee_salaries
         (tenant_id, organization_id, employee_id, effective_from, structure_id, amounts, status, requested_by)
       VALUES ($1, $2, $3, '2026-01-01', $4, $5::jsonb, 'active', $6)`,
      [
        scopeC.tenantId,
        scopeC.organizationId,
        wageEmployee,
        structure.rows[0]!.id,
        JSON.stringify([{ componentId: compC.basic, amount: '20000.00' }]),
        financeC1.id,
      ],
    );
  });

  fakeInputs = new FakeInputsPort();
  const setReg = (
    scope: TxScope,
    month: { startDate: string; endDate: string; registerId: string },
    lines: LockedRegisterLine[],
    consumedRefId: string | null = null,
  ) =>
    fakeInputs.setRegister(
      scope,
      month.startDate,
      month.endDate,
      month.registerId,
      lines,
      consumedRefId,
    );
  setReg(scopeA, months.M, [line(employeesA.a), line(employeesA.b), line(employeesA.c)]);
  setReg(scopeA, months.M2, [line(employeesA.a)], consumedRef);
  setReg(scopeA, months.M3, [line(employeesA.a)]);
  setReg(scopeA, months.M4, [line(employeesA.a), line(employeesA.b), line(employeesA.c)]);
  setReg(scopeA, months.M5, [line(employeesA.a), line(employeesA.b), line(employeesA.c)]);
  setReg(scopeB, monthB, []);
  setReg(scopeC, monthC, [line(wageEmployee)]);

  calculator = new PayrollCalculator(fakeInputs as unknown as PayrollInputsPort);
  queueAdd = vi.fn(() => Promise.resolve({ id: 'job' }));
  queueGetJob = vi.fn(() => Promise.resolve(undefined));
  const fakeQueue = { add: queueAdd, getJob: queueGetJob };
  approvals = new ApprovalsService(db, audit, fakeNotify, directory, caller, () => now);
  runs = new PayrollRunsService(
    db,
    caller,
    audit,
    approvals,
    ledger,
    fakeInputs as unknown as PayrollInputsPort,
    calculator,
    fakeQueue as never,
  );
  lockedDates = new PayrollLockedCheck();
  new PayrollRunsModule(approvals, runs, lockedDates).onModuleInit();

  const moduleRef = await Test.createTestingModule({
    controllers: [PayrollRunsController],
    providers: [
      { provide: DB, useValue: db },
      { provide: PayrollRunsCaller, useValue: caller },
      { provide: PayrollRunsService, useValue: runs },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  app.useGlobalGuards(new RouteGrantGuard(app.get(Reflector)));
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;

  await publishPayrollWorkflow(usersA.founder1);
  await publishPayrollWorkflow(founderC);
  rolesByOrg.set(scopeC.organizationId, {
    finance: [financeC1.id, financeC2.id],
    founder: [founderC.id],
  });
});

afterAll(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

class RouteGrantGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const action = this.reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (action === undefined) throw refused('no_permission');
    const decision = can(principalNow(), action);
    if (!decision.allowed) throw refused(decision.reason);
    return true;
  }
}

const refused = (reason: DenyReason) =>
  new ForbiddenException({ code: 'forbidden', reason, message: 'Forbidden' });

describe('payroll runs (F30)', () => {
  it('I1 create needs a locked register and one live run per month', async () => {
    fakeInputs.nullReturn = true;
    let res = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: months.M.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(errorOf(res.body).code).toBe('payroll_register_not_locked');

    fakeInputs.nullReturn = false;
    res = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: months.M.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const run = PayrollRunDetailDtoSchema.parse(res.body);
    expect(run.status).toBe('draft');
    expect(run.runVersion).toBe(1);
    expect(run.isTrial).toBe(false);
    runMainId = run.id;

    res = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: months.M.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status).toBe(409);
    expect(errorOf(res.body).code).toBe('payroll_run_exists');

    res = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: months.M2.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status).toBe(409);
    expect(errorOf(res.body).code).toBe('register_consumed');

    res = await createRunRequest(financeC1, {
      fiscalPeriodId: monthC.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const trialRun = PayrollRunDetailDtoSchema.parse(res.body);
    expect(trialRun.isTrial).toBe(true);
    runTrialId = trialRun.id;

    res = await createRunRequest(financeB, {
      fiscalPeriodId: monthB.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    runBId = PayrollRunDetailDtoSchema.parse(res.body).id;
  });

  it('I2 calculation writes payslips and problems and reads only the register', async () => {
    fakeInputs.calls = [];
    const res = await postRun(usersA.finance1, `/v1/payroll/runs/${runMainId}/calculate`, {
      expectedVersion: 1,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(queueAdd).toHaveBeenCalledWith(
      PAYROLL_CALCULATE_JOB,
      expect.objectContaining({
        tenantId: scopeA.tenantId,
        organizationId: scopeA.organizationId,
        payrollRunId: runMainId,
        actorId: usersA.finance1.id,
      }),
      expect.objectContaining({
        jobId: payrollCalculateJobId(runMainId),
        removeOnComplete: true,
        removeOnFail: true,
      }),
    );
    expect(runMainId).toBeTruthy();

    const outcome = await calcDirect(runMainId);
    expect(outcome).toBe('calculated');
    expect(fakeInputs.calls.length).toBeGreaterThan(0);
    expect(fakeInputs.calls.every((name) => name === 'getLockedRegister')).toBe(true);

    const detailRes = await getRun(usersA.finance1, runMainId);
    expect(detailRes.status, JSON.stringify(detailRes.body)).toBe(200);
    const detail = PayrollRunDetailDtoSchema.parse(detailRes.body);
    expect(detail.status).toBe('calculated');
    expect(detail.totals.employees).toBe(2);
    expect(detail.totals.employerContributions).toBe('16000.00');
    expect(detail.payslipCount).toBe(2);
    expect(detail.blockers).toBe(1);
    expect(detail.warnings).toBe(1);

    const listRes = await request(baseUrl).get(`/v1/payroll/runs/${runMainId}/payslips`);
    expect(listRes.status).toBe(200);
    const rows = PayslipRowDtoSchema.array().parse(listRes.body);
    expect(rows).toHaveLength(2);
    const aRow = rows.find((row) => row.employeeName === 'Alpha Rao');
    expect(aRow).toBeDefined();
    expect(aRow).toMatchObject({
      gross: AMOUNTS.aBasic,
      deductions: AMOUNTS.aTax,
      net: AMOUNTS.aNet,
    });
    payslipIdForRead = aRow!.id;
    expect(rows.some((row) => row.employeeName === 'Beta Shah')).toBe(false);
    const cRow = rows.find((row) => row.employeeName === 'Gamma Lama');
    expect(cRow).toBeDefined();

    const aDetailRes = await request(baseUrl).get(
      `/v1/payroll/runs/${runMainId}/payslips/${payslipIdForRead}`,
    );
    expect(aDetailRes.status).toBe(200);
    const aDetail = PayslipDetailDtoSchema.parse(aDetailRes.body);
    expect(aDetail.lines).toHaveLength(3);
    expect(aDetail.lines.map((line) => line.code).sort()).toEqual(['BASIC', 'SSF_ER', 'TAX']);

    const excRes = await request(baseUrl).get(`/v1/payroll/runs/${runMainId}/exceptions`);
    expect(excRes.status).toBe(200);
    const exceptions = PayrollExceptionDtoSchema.array().parse(excRes.body);
    expect(exceptions.some((e) => e.code === 'NO_SALARY' && e.severity === 'blocks')).toBe(true);
    expect(
      exceptions.some(
        (e) =>
          e.code === 'NO_BANK_ACCOUNT' && e.severity === 'warns' && e.employeeName === 'Gamma Lama',
      ),
    ).toBe(true);

    const { rows: auditRows } = await ownerPool.query<{ meta_text: string; after_text: string }>(
      `SELECT meta::text AS meta_text, after::text AS after_text FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_id = $2 AND action = 'payroll.run.calculated'`,
      [scopeA.tenantId, runMainId],
    );
    expect(auditRows.length).toBeGreaterThan(0);
    for (const row of auditRows) {
      expect(row.meta_text).not.toContain('50000');
      expect(row.meta_text).not.toContain('45000');
      expect(row.after_text ?? '').not.toContain('50000');
    }
  });

  it('I3 a second calculation of the same inputs gives the same figures', async () => {
    const before = await getRun(usersA.finance1, runMainId);
    const beforeDetail = PayrollRunDetailDtoSchema.parse(before.body);
    const beforeRows = PayslipRowDtoSchema.array().parse(
      (await request(baseUrl).get(`/v1/payroll/runs/${runMainId}/payslips`)).body,
    );
    const beforeAmounts = beforeRows
      .map((row) => `${row.employeeName}:${row.gross}:${row.deductions}:${row.net}`)
      .sort();
    expect(await calcDirect(runMainId)).toBe('calculated');
    const after = await getRun(usersA.finance1, runMainId);
    const afterDetail = PayrollRunDetailDtoSchema.parse(after.body);
    expect(afterDetail.configHash).toBe(beforeDetail.configHash);
    const afterRows = PayslipRowDtoSchema.array().parse(
      (await request(baseUrl).get(`/v1/payroll/runs/${runMainId}/payslips`)).body,
    );
    const afterAmounts = afterRows
      .map((row) => `${row.employeeName}:${row.gross}:${row.deductions}:${row.net}`)
      .sort();
    expect(afterAmounts).toEqual(beforeAmounts);
    const { rows: countRows } = await ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.payslips WHERE run_id = $1`,
      [runMainId],
    );
    expect(countRows[0]!.n).toBe(2);
    const { rows: lineRows } = await ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.payslip_lines pl
         JOIN app.payslips p ON p.id = pl.payslip_id WHERE p.run_id = $1`,
      [runMainId],
    );
    expect(lineRows[0]!.n).toBe(6);
  });

  it('I4 submit is refused while a problem blocks, and for example settings on a non-trial run', async () => {
    let version = (await runRow(runMainId)).version;
    let res = await postRun(usersA.finance1, `/v1/payroll/runs/${runMainId}/submit`, {
      expectedVersion: version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    let err = errorOf(res.body);
    expect(err.code).toBe('payroll_run_has_blockers');
    expect(err.details?.codes).toBe('NO_SALARY');

    await inTx(appPool, scopeA, (c) =>
      c.query(
        `INSERT INTO app.employee_salaries
           (tenant_id, organization_id, employee_id, effective_from, structure_id, amounts, status, requested_by)
         VALUES ($1, $2, $3, '2026-01-01', $4, $5::jsonb, 'active', $6)`,
        [
          scopeA.tenantId,
          scopeA.organizationId,
          employeesA.b,
          salaryStructureA,
          JSON.stringify([{ componentId: componentsA.basic, amount: '0.00' }]),
          usersA.finance1.id,
        ],
      ),
    );
    await inTx(appPool, scopeA, (c) =>
      c.query(`UPDATE app.payroll_component_versions SET is_example = true WHERE id = $1`, [
        componentsA.taxVersion,
      ]),
    );
    fakeInputs.setRegister(scopeA, months.M4.startDate, months.M4.endDate, months.M4.registerId, [
      line(employeesA.a),
      line(employeesA.c),
    ]);
    res = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: months.M4.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const exampleRunId = PayrollRunDetailDtoSchema.parse(res.body).id;
    expect(await calcDirect(exampleRunId)).toBe('calculated');
    version = (await runRow(exampleRunId)).version;
    res = await postRun(usersA.finance1, `/v1/payroll/runs/${exampleRunId}/submit`, {
      expectedVersion: version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    err = errorOf(res.body);
    expect(err.code).toBe('payroll_run_example_config');

    // A trial run with example settings submits despite the EXAMPLE_CONFIG warning.
    expect(await calcDirect(runTrialId, scopeC, financeC1)).toBe('calculated');
    version = (await runRow(runTrialId)).version;
    res = await postRun(financeC1, `/v1/payroll/runs/${runTrialId}/submit`, {
      expectedVersion: version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(PayrollRunDetailDtoSchema.parse(res.body).status).toBe('pending_approval');
  });

  it('I5 submit is refused when settings changed after the calculation', async () => {
    await inTx(appPool, scopeA, (c) =>
      c.query(`UPDATE app.payroll_component_versions SET is_example = false WHERE id = $1`, [
        componentsA.taxVersion,
      ]),
    );
    let res = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: months.M5.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    runStaleId = PayrollRunDetailDtoSchema.parse(res.body).id;
    expect(await calcDirect(runStaleId)).toBe('calculated');

    const monthEnd = months.M5.endDate;
    await inTx(appPool, scopeA, async (c) => {
      await c.query(`UPDATE app.payroll_component_versions SET effective_to = $2 WHERE id = $1`, [
        componentsA.taxVersion,
        monthEnd,
      ]);
      await c.query(
        `INSERT INTO app.payroll_component_versions
           (tenant_id, organization_id, component_id, effective_from, formula, params, is_example, created_by)
         VALUES ($1, $2, $3, $4, 'BASIC * 0.1', '{}'::jsonb, false, $5)`,
        [scopeA.tenantId, scopeA.organizationId, componentsA.tax, monthEnd, usersA.founder1.id],
      );
    });
    let version = (await runRow(runStaleId)).version;
    res = await postRun(usersA.finance1, `/v1/payroll/runs/${runStaleId}/submit`, {
      expectedVersion: version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(errorOf(res.body).code).toBe('payroll_run_stale');
    expect(await calcDirect(runStaleId)).toBe('calculated');
    version = (await runRow(runStaleId)).version;
    res = await postRun(usersA.finance1, `/v1/payroll/runs/${runStaleId}/submit`, {
      expectedVersion: version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const detail = PayrollRunDetailDtoSchema.parse(res.body);
    expect(detail.status).toBe('pending_approval');
    runStaleRequestId = detail.approvalRequestId!;
  });

  it('I6 submit starts the approval with no amount, and the preparer cannot approve', async () => {
    expect(await calcDirect(runMainId)).toBe('calculated');
    const version = (await runRow(runMainId)).version;
    const res = await postRun(usersA.finance1, `/v1/payroll/runs/${runMainId}/submit`, {
      expectedVersion: version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const detail = PayrollRunDetailDtoSchema.parse(res.body);
    expect(detail.status).toBe('pending_approval');
    expect(detail.approvalRequestId).not.toBeNull();
    const requestId = detail.approvalRequestId!;
    const { rows } = await ownerPool.query<{
      snapshot: unknown;
      facts: unknown;
      snapshot_text: string;
      facts_text: string;
    }>(
      `SELECT snapshot, facts, snapshot::text AS snapshot_text, facts::text AS facts_text
         FROM app.approval_requests WHERE id = $1`,
      [requestId],
    );
    const requestText = JSON.stringify(rows[0]!.snapshot) + JSON.stringify(rows[0]!.facts);
    expect(requestText).not.toContain('50000');
    expect(requestText).not.toContain('45000');

    await expect(actOn(usersA.finance1, requestId, 'approve')).rejects.toMatchObject({
      status: 403,
    });

    const { rows: auditRows } = await ownerPool.query<{
      before_text: string | null;
      after_text: string | null;
      meta_text: string | null;
    }>(
      `SELECT before::text AS before_text, after::text AS after_text, meta::text AS meta_text
         FROM audit.audit_events
        WHERE tenant_id = $1 AND organization_id = $2
          AND entity_type IN ('payslips', 'payslip_lines')`,
      [scopeA.tenantId, scopeA.organizationId],
    );
    expect(auditRows.length).toBeGreaterThan(0);
    for (const row of auditRows) {
      for (const text of [row.before_text ?? '', row.after_text ?? '', row.meta_text ?? '']) {
        expect(text).not.toContain('50000.00');
        expect(text).not.toContain('45000.00');
        expect(text).not.toContain('5000.00');
      }
    }
  });

  it('I7 approval locks the run, finalises payslips, consumes the register and writes the posting', async () => {
    const requestId = (await runRow(runMainId)).approval_request_id!;
    const spy = vi.spyOn(ledger, 'recordPosting');
    await actOn(usersA.finance2, requestId, 'approve');
    await actOn(usersA.founder1, requestId, 'approve');
    const locked = await runRow(runMainId);
    expect(locked.status).toBe('locked');
    expect(locked.locked_at).not.toBeNull();
    const { rows: slipRows } = await ownerPool.query<{ status: string }>(
      `SELECT status FROM app.payslips WHERE run_id = $1`,
      [runMainId],
    );
    expect(slipRows).toHaveLength(3);
    expect(slipRows.every((row) => row.status === 'final')).toBe(true);

    const consumed = fakeInputs.markConsumedCalls.filter(
      (call) => call.registerId === months.M.registerId,
    );
    expect(consumed).toHaveLength(1);
    expect(consumed[0]!.financeRefId).toBe(runMainId);
    const postingCall = spy.mock.calls.find(
      (call) => (call[3] as { eventType?: string }).eventType === 'finance.payroll_run.locked',
    );
    expect(postingCall).toBeDefined();
    expect(postingCall![0]).toBe(consumed[0]!.tx);
    spy.mockRestore();

    const { rows: eventRows } = await ownerPool.query<{
      id: string;
      accounting_date: string;
      payload: { components: { key: string; amount: string }[] };
    }>(
      `SELECT id, accounting_date::text AS accounting_date, payload FROM app.posting_events
        WHERE tenant_id = $1 AND organization_id = $2
          AND source_type = 'payroll_run' AND source_id = $3
          AND event = 'finance.payroll_run.locked'`,
      [scopeA.tenantId, scopeA.organizationId, runMainId],
    );
    expect(eventRows).toHaveLength(1);
    expect(eventRows[0]!.accounting_date).toBe(months.M.endDate);
    lockedEventId = eventRows[0]!.id;
    const byKey = new Map(
      eventRows[0]!.payload.components.map((component) => [component.key, component.amount]),
    );
    expect(byKey.get('earning')).toBe('80000.00');
    expect(byKey.get('deduction')).toBe('8000.00');
    expect(byKey.get('employer_contribution')).toBe('16000.00');
    expect(byKey.get('net_pay')).toBe('72000.00');
  });

  it('I8 a trial run locks without a posting', async () => {
    const requestId = (await runRow(runTrialId)).approval_request_id!;
    await actOn(financeC2, requestId, 'approve');
    await actOn(founderC, requestId, 'approve');
    const locked = await runRow(runTrialId);
    expect(locked.status).toBe('locked');
    const { rows } = await ownerPool.query(
      `SELECT 1 FROM app.posting_events
        WHERE tenant_id = $1 AND organization_id = $2
          AND source_type = 'payroll_run' AND source_id = $3`,
      [scopeC.tenantId, scopeC.organizationId, runTrialId],
    );
    expect(rows).toHaveLength(0);
  });

  it('I9 a locked run cannot change', async () => {
    const before = await runRow(runMainId);
    const { rows: beforeSlips } = await ownerPool.query(
      `SELECT id, gross, deductions, net, status FROM app.payslips WHERE run_id = $1 ORDER BY id`,
      [runMainId],
    );
    let res = await postRun(usersA.finance1, `/v1/payroll/runs/${runMainId}/calculate`, {
      expectedVersion: before.version,
    });
    expect(res.status).toBe(409);
    expect(errorOf(res.body).code).toBe('invalid_transition');
    res = await postRun(usersA.finance1, `/v1/payroll/runs/${runMainId}/submit`, {
      expectedVersion: before.version,
    });
    expect(res.status).toBe(409);
    expect(errorOf(res.body).code).toBe('invalid_transition');
    res = await postRun(usersA.finance1, `/v1/payroll/runs/${runMainId}/cancel`, {
      expectedVersion: before.version,
      reason: 'Not needed',
    });
    expect(res.status).toBe(409);
    expect(errorOf(res.body).code).toBe('invalid_transition');
    const { rows: afterSlips } = await ownerPool.query(
      `SELECT id, gross, deductions, net, status FROM app.payslips WHERE run_id = $1 ORDER BY id`,
      [runMainId],
    );
    expect(afterSlips).toEqual(beforeSlips);
  });

  it('I10 supersede before payout creates version 2', async () => {
    const before = await runRow(runMainId);
    let res = await postRun(usersA.finance1, `/v1/payroll/runs/${runMainId}/supersede`, {
      expectedVersion: before.version,
      reason: 'Correct the month',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const requested = PayrollRunDetailDtoSchema.parse(res.body);
    expect(requested.status).toBe('locked');
    expect(requested.approvalRequestId).not.toBeNull();
    const requestId = requested.approvalRequestId!;

    await actOn(usersA.finance2, requestId, 'approve');
    await actOn(usersA.founder1, requestId, 'approve');
    const superseded = await runRow(runMainId);
    expect(superseded.status).toBe('superseded');
    const { rows: reasonRows } = await ownerPool.query<{ superseded_reason: string }>(
      `SELECT superseded_reason FROM app.payroll_runs WHERE id = $1`,
      [runMainId],
    );
    expect(reasonRows[0]!.superseded_reason).toBe('Correct the month');

    const { rows: events } = await ownerPool.query<{
      id: string;
      reverses_event_id: string | null;
    }>(
      `SELECT id, reverses_event_id FROM app.posting_events
        WHERE tenant_id = $1 AND organization_id = $2
          AND source_type = 'payroll_run' AND source_id = $3
          AND event = 'finance.payroll_run.superseded'`,
      [scopeA.tenantId, scopeA.organizationId, runMainId],
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.reverses_event_id).toBe(lockedEventId);

    const { rows: v2Rows } = await ownerPool.query<{
      id: string;
      status: string;
      input_register_id: string;
      prepared_by: string;
    }>(
      `SELECT id, status, input_register_id, prepared_by FROM app.payroll_runs
        WHERE tenant_id = $1 AND organization_id = $2 AND fiscal_period_id = $3
          AND kind = 'regular' AND run_version = 2`,
      [scopeA.tenantId, scopeA.organizationId, months.M.periodId],
    );
    expect(v2Rows).toHaveLength(1);
    expect(v2Rows[0]).toMatchObject({
      status: 'draft',
      input_register_id: months.M.registerId,
      prepared_by: usersA.finance1.id,
    });
    runV2Id = v2Rows[0]!.id;

    expect(await calcDirect(runV2Id)).toBe('calculated');
    const v2Version = (await runRow(runV2Id)).version;
    res = await postRun(usersA.finance1, `/v1/payroll/runs/${runV2Id}/submit`, {
      expectedVersion: v2Version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const v2RequestId = PayrollRunDetailDtoSchema.parse(res.body).approvalRequestId!;
    await actOn(usersA.finance2, v2RequestId, 'approve');
    await actOn(usersA.founder1, v2RequestId, 'approve');
    expect((await runRow(runV2Id)).status).toBe('locked');
    const consumed = fakeInputs.markConsumedCalls.filter(
      (call) => call.registerId === months.M.registerId,
    );
    expect(consumed).toHaveLength(1);
  });

  it('I11 return and cancel', async () => {
    await actOn(usersA.finance2, runStaleRequestId, 'return', 'Fix the inputs');
    expect((await runRow(runStaleId)).status).toBe('calculated');
    const { rows: returnedAudit } = await ownerPool.query(
      `SELECT 1 FROM audit.audit_events
        WHERE tenant_id = $1 AND organization_id = $2
          AND entity_id = $3 AND action = 'payroll.run.returned'`,
      [scopeA.tenantId, scopeA.organizationId, runStaleId],
    );
    expect(returnedAudit.length).toBeGreaterThan(0);

    let res = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: months.M3.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const cancelRunId = PayrollRunDetailDtoSchema.parse(res.body).id;
    res = await postRun(usersA.finance1, `/v1/payroll/runs/${cancelRunId}/cancel`, {
      expectedVersion: 1,
      reason: 'Not needed',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(PayrollRunDetailDtoSchema.parse(res.body).status).toBe('cancelled');

    res = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: months.M3.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const replacement = PayrollRunDetailDtoSchema.parse(res.body);
    expect(replacement.status).toBe('draft');
    expect(replacement.runVersion).toBe(2);
  });

  it('I12 payroll run routes need the payroll keys', async () => {
    const payslipId = payslipIdForRead;
    const gets = [
      '/v1/payroll/runs',
      `/v1/payroll/runs/${runMainId}`,
      `/v1/payroll/runs/${runMainId}/exceptions`,
      `/v1/payroll/runs/${runMainId}/payslips`,
      `/v1/payroll/runs/${runMainId}/payslips/${payslipId}`,
    ];
    as(usersA.clerk1);
    for (const path of gets) {
      const res = await request(baseUrl).get(path);
      expect(res.status, path).toBe(403);
      expect(errorOf(res.body).code).toBe('forbidden');
    }
    const posts: { path: string; body: Record<string, unknown> }[] = [
      {
        path: '/v1/payroll/runs',
        body: { fiscalPeriodId: months.M.periodId, kind: 'regular', isTrial: false },
      },
      { path: `/v1/payroll/runs/${runMainId}/calculate`, body: { expectedVersion: 1 } },
      { path: `/v1/payroll/runs/${runMainId}/submit`, body: { expectedVersion: 1 } },
      {
        path: `/v1/payroll/runs/${runMainId}/cancel`,
        body: { expectedVersion: 1, reason: 'x' },
      },
      {
        path: `/v1/payroll/runs/${runMainId}/supersede`,
        body: { expectedVersion: 1, reason: 'x' },
      },
    ];
    for (const post of posts) {
      const res = await postRun(usersA.clerk1, post.path, post.body);
      expect(res.status, post.path).toBe(403);
      expect(errorOf(res.body).code).toBe('forbidden');
    }

    const readOnlyGrants = new Map(usersA.finance1.grants);
    readOnlyGrants.delete('payroll.run.prepare');
    const financeReadOnly: User = { ...usersA.finance1, grants: readOnlyGrants };
    as(financeReadOnly);
    const listRes = await request(baseUrl).get('/v1/payroll/runs');
    expect(listRes.status).toBe(200);
    PayrollRunDtoSchema.array().parse(listRes.body);
    const createRes = await postRun(financeReadOnly, '/v1/payroll/runs', {
      fiscalPeriodId: months.M.periodId,
      kind: 'off_cycle',
      isTrial: false,
    });
    expect(createRes.status).toBe(403);
    as(usersA.finance1);
  });

  it('P1 100 employees calculate under 60 seconds', async () => {
    const ids = await inTx(appPool, scopeA, async (c) => {
      const inserted = await c.query<{ id: string }>(
        `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status)
         SELECT $1, $2, 'P1-' || lpad(g::text, 3, '0'), 'Perf ' || g, 'active'
           FROM generate_series(1, 100) AS g
         RETURNING id`,
        [scopeA.tenantId, scopeA.organizationId],
      );
      const employeeIds = inserted.rows.map((row) => row.id);
      for (const employeeId of employeeIds) {
        await c.query(
          `INSERT INTO app.employee_salaries
             (tenant_id, organization_id, employee_id, effective_from, structure_id, amounts, status, requested_by)
           VALUES ($1, $2, $3, '2026-01-01', $4, $5::jsonb, 'active', $6)`,
          [
            scopeA.tenantId,
            scopeA.organizationId,
            employeeId,
            salaryStructureA,
            JSON.stringify([{ componentId: componentsA.basic, amount: '10000.00' }]),
            usersA.finance1.id,
          ],
        );
      }
      return employeeIds;
    });
    fakeInputs.setRegister(
      scopeA,
      months.M7.startDate,
      months.M7.endDate,
      months.M7.registerId,
      ids.map((id) => line(id)),
    );
    const res = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: months.M7.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const perfRunId = PayrollRunDetailDtoSchema.parse(res.body).id;
    const started = performance.now();
    expect(await calcDirect(perfRunId)).toBe('calculated');
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(60_000);
    const { rows } = await ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.payslips WHERE run_id = $1`,
      [perfRunId],
    );
    expect(rows[0]!.n).toBe(100);
  });

  it("L1 F28's locked-run registry answers from the runs this unit locks", async () => {
    expect(await calcDirect(runBId, scopeB, financeB)).toBe('calculated');
    const lockedFrom = (scope: TxScope, day: string) =>
      withTx(
        db,
        scope,
        systemActor('payroll-runs-test'),
        (tx) => lockedDates.lockedFrom(tx, scope, day),
        { audit: 'lazy' },
      );
    await expect(lockedFrom(scopeA, months.M.startDate)).resolves.toBe(true);
    await expect(lockedFrom(scopeA, months.M.endDate)).resolves.toBe(true);
    await expect(lockedFrom(scopeA, '2027-01-01')).resolves.toBe(false);
    await expect(lockedFrom(scopeB, months.M.startDate)).resolves.toBe(false);
    await expect(lockedFrom(scopeA, months.M.startDate)).resolves.toBe(true);
  });

  it("L2 F28's version check refuses a date inside a locked run", async () => {
    const assertOpen = (scope: TxScope, day: string) =>
      withTx(
        db,
        scope,
        systemActor('payroll-runs-test'),
        (tx) => lockedDates.assertOpen(tx, scope, day),
        { audit: 'lazy' },
      );
    await expect(assertOpen(scopeA, months.M.startDate)).rejects.toMatchObject({
      code: 'payroll_version_overlaps_locked_run',
      details: { effectiveFrom: months.M.startDate },
    });
    await expect(assertOpen(scopeA, months.M.startDate)).rejects.toBeInstanceOf(PayrollError);
    await expect(assertOpen(scopeA, '2027-01-01')).resolves.toBeUndefined();
  });

  it('BUG-A1 detail.paidCount counts payslips with paid_payout_id without a test-only setter', async () => {
    const paidMonth = await seedMonth(scopeA, usersA.finance1, {
      name: 'Month M8',
      startDate: '2027-06-01',
      endDate: '2027-06-30',
      periodNo: 7,
    });
    fakeInputs.setRegister(scopeA, '2027-06-01', '2027-06-30', paidMonth.registerId, [
      line(employeesA.a),
      line(employeesA.b),
    ]);
    const created = await createRunRequest(usersA.finance1, {
      fiscalPeriodId: paidMonth.periodId,
      kind: 'regular',
      isTrial: false,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const paidRunId = PayrollRunDetailDtoSchema.parse(created.body).id;
    expect(await calcDirect(paidRunId)).toBe('calculated');

    as(usersA.finance1);
    const beforeDetail = PayrollRunDetailDtoSchema.parse(
      (await request(baseUrl).get(`/v1/payroll/runs/${paidRunId}`)).body,
    );
    expect(beforeDetail.paidCount).toBe(0);

    const { rows: slipRows } = await ownerPool.query<{ id: string; employee_id: string }>(
      `SELECT id, employee_id FROM app.payslips WHERE run_id = $1 ORDER BY id LIMIT 1`,
      [paidRunId],
    );
    const slip = slipRows[0]!;
    await inTx(ownerPool, scopeA, async (c) => {
      const { rows: bankRows } = await c.query<{ id: string }>(
        `INSERT INTO app.company_bank_accounts (tenant_id, organization_id, name, bank_name, last4, currency)
         VALUES ($1, $2, 'Payroll Bank', 'Nabil Bank', '4321', 'NPR') RETURNING id`,
        [scopeA.tenantId, scopeA.organizationId],
      );
      const { rows: payoutRows } = await c.query<{ id: string }>(
        `INSERT INTO app.payouts
           (tenant_id, organization_id, payee_kind, employee_id, payroll_run_id, method, from_bank_account_id, currency, amount, paid_on, status, recorded_by)
         VALUES ($1, $2, 'employee', $3, $4, 'bank_transfer', $5, 'NPR', '1000.00', '2027-06-30', 'recorded', $6)
         RETURNING id`,
        [
          scopeA.tenantId,
          scopeA.organizationId,
          slip.employee_id,
          paidRunId,
          bankRows[0]!.id,
          usersA.finance1.id,
        ],
      );
      await c.query(
        `INSERT INTO app.payout_lines
           (tenant_id, organization_id, payout_id, line_no, source_kind, payslip_id, amount)
         VALUES ($1, $2, $3, 1, 'payslip', $4, '1000.00')`,
        [scopeA.tenantId, scopeA.organizationId, payoutRows[0]!.id, slip.id],
      );
      await c.query(
        `UPDATE app.payouts
            SET status = 'confirmed', number = 'PV-2083-0001', seq = 1, fiscal_year = '2083/84',
                fx_rate = '1.000000', amount_npr = '1000.00', confirmed_by = $1, confirmed_at = now()
          WHERE id = $2`,
        [usersA.finance2.id, payoutRows[0]!.id],
      );
      await c.query(`UPDATE app.payslips SET paid_payout_id = $1 WHERE id = $2`, [
        payoutRows[0]!.id,
        slip.id,
      ]);
    });

    as(usersA.finance1);
    const afterDetail = PayrollRunDetailDtoSchema.parse(
      (await request(baseUrl).get(`/v1/payroll/runs/${paidRunId}`)).body,
    );
    expect(afterDetail.paidCount).toBe(1);
  });

  it('BUG-A4 concurrent duplicate run creation returns 201 and 409 payroll_run_exists (never 500 25P02)', async () => {
    const raceMonth = await seedMonth(scopeA, usersA.finance1, {
      name: 'Month M9',
      startDate: '2027-07-01',
      endDate: '2027-07-31',
      periodNo: 8,
    });
    fakeInputs.setRegister(scopeA, '2027-07-01', '2027-07-31', raceMonth.registerId, [
      line(employeesA.a),
    ]);
    as(usersA.finance1);
    const body = { fiscalPeriodId: raceMonth.periodId, kind: 'regular' as const, isTrial: false };
    const [r1, r2] = await Promise.all([
      request(baseUrl).post('/v1/payroll/runs').set('Idempotency-Key', randomUUID()).send(body),
      request(baseUrl).post('/v1/payroll/runs').set('Idempotency-Key', randomUUID()).send(body),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses, JSON.stringify([r1.body, r2.body])).toEqual([201, 409]);
    const winner = r1.status === 201 ? r1 : r2;
    const loser = r1.status === 409 ? r1 : r2;
    const winnerDto = PayrollRunDetailDtoSchema.parse(winner.body);
    expect(errorOf(loser.body).code).toBe('payroll_run_exists');
    expect(errorOf(loser.body).details?.runId).toBe(winnerDto.id);
  });
});
