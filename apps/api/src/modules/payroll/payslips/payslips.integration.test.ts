// Integration tests of payslip publication and lists (P7 unit F31, tests I1 to I9 and W1) on real Postgres. Real:
// migrations, bos_app queries with explicit scope, controllers over HTTP, AuditService, NotifyService, EventsService
// and PayrollRunsService.get. Faked: request caller, authz guard via the real can(), the BullMQ queue and the
// documents service (not used by publish/list/mine).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/payslips/payslips.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ErrorBodySchema,
  MyPayslipDtoSchema,
  PayrollRunDetailDtoSchema,
  PayslipRowDtoSchema,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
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

import { configureApp } from '../../../app.setup';
import { AuditService } from '../../../platform/audit/audit.service';
import { can, type DenyReason } from '../../../platform/authz/can';
import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../../platform/authz/decorators';
import type { Principal } from '../../../platform/authz/principal';
import type { UserDirectory } from '../../../platform/authz/user-directory';
import type { CoreConfig } from '../../../platform/config/config';
import { JwtVerifier } from '../../../platform/auth/jwt-verifier';
import { STEP_UP_MAX_AGE_SECONDS } from '../../../platform/auth/step-up';
import { DB, type Db } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';
import type { ApprovalsService } from '../../approvals/requests.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import type { LedgerService } from '../../ledger/ledger.service';
import { WorkSummaryService } from '../../me/work-summary.service';
import type { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import type { PayrollCalculator } from '../runs/payroll-calculator';
import { PayrollRunsCaller } from '../runs/payroll-runs.caller';
import { PayrollRunsService } from '../runs/payroll-runs.service';
import { MyPayslipsController } from './my-payslips.controller';
import { PayslipRenderNudge } from './payslip-render.nudge';
import { PayslipsCaller, PayslipsService } from './payslips.service';
import { PayslipsWorkProvider } from './payslips-work.provider';
import { PayslipsController } from './payslips.controller';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

const PERIOD = 'Shrawan 2082';
const PERIOD_END = '2026-08-16';

interface User {
  id: string;
  role: RoleKey;
  scope: TxScope;
  grants: Map<Permission, Scope>;
}

const grantsOf = (role: RoleKey): Map<Permission, Scope> =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

interface Fixture {
  scope: TxScope;
  users: {
    founder1: User;
    founder2: User;
    finance1: User;
    finance2: User;
    clerk1: User;
    empA: User;
    empC: User;
    noEmp: User;
    runReader: User;
  };
  employees: { a: string; b: string; c: string; d: string };
  payslips: { a: string; b: string; c: string };
  runId: string;
  fiscalPeriodId: string;
  registerId: string;
  periodName: string;
}

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let app: INestApplication;
let baseUrl: string;
let audit: AuditService;
let notify: NotifyService;
let events: EventsService;
let payslips: PayslipsService;
let runs: PayrollRunsService;
const emails = new Map<string, string>();
const nudgeMany = vi.fn().mockResolvedValue(undefined);
let queueAddBulk: ReturnType<typeof vi.fn>;
let queueAdd: ReturnType<typeof vi.fn>;

const current: { user: User } = { user: undefined as never };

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
  current: () => ({
    scope: current.user.scope,
    actor: { kind: 'user' as const, id: current.user.id, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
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
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:payslips-test'],
      ['bos.correlation_id', `payslips-test:${randomUUID()}`],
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

async function seedCompany(options: {
  books: 'live' | 'trial' | 'none';
  example?: boolean;
  trialRun?: boolean;
  periodName?: string;
}): Promise<Fixture> {
  const tenant = await createTenantWithEntity(appPool);
  const scope: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const makeUser = async (role: RoleKey, grants = grantsOf(role)): Promise<User> => {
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
  const periodName = options.periodName ?? PERIOD;
  const ids = await inTx(ownerPool, scope, async (c) => {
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
      [scope.tenantId, scope.organizationId, fy.id, periodName, PERIOD_END],
    );
    const ap = await q<{ id: string }>(
      `INSERT INTO app.attendance_periods
         (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
       VALUES ($1, $2, '2026-07-17', $3, 2083, 1, 'locked', now(), $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, PERIOD_END, users.finance1.id],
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
    ) => {
      const p = await q<{ id: string }>(
        `INSERT INTO app.payslips
           (tenant_id, organization_id, run_id, employee_id, gross, deductions, net, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'final') RETURNING id`,
        [scope.tenantId, scope.organizationId, runId, employeeId, gross, deductions, net],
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
    const aId = await payslip(run.id, employees.a, '50000.00', '5000.00', '45000.00');
    const bId = await payslip(run.id, employees.b, '40000.00', '4000.00', '36000.00');
    const cId = await payslip(run.id, employees.c, '30000.00', '3000.00', '27000.00');
    return {
      runId: run.id,
      a: aId,
      b: bId,
      c: cId,
      fiscalPeriodId: fp.id,
      registerId: reg.id,
      employees,
    };
  });
  return {
    scope,
    users,
    employees: ids.employees,
    payslips: { a: ids.a, b: ids.b, c: ids.c },
    runId: ids.runId,
    fiscalPeriodId: ids.fiscalPeriodId,
    registerId: ids.registerId,
    periodName,
  };
}

async function seedSecondRun(f: Fixture): Promise<{ runId: string; payslipId: string }> {
  return await inTx(ownerPool, f.scope, async (c) => {
    const q = async <T extends Record<string, unknown>>(text: string, values: unknown[]) =>
      (await c.query<T>(text, values)).rows[0]!;
    const fy = await q<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2084/85', '2027-07-17', '2028-07-16') RETURNING id`,
      [f.scope.tenantId, f.scope.organizationId],
    );
    const fp = await q<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, 1, 2084, 1, 'Shrawan 2083', '2027-07-17', '2027-08-16') RETURNING id`,
      [f.scope.tenantId, f.scope.organizationId, fy.id],
    );
    const run = await q<{ id: string }>(
      `INSERT INTO app.payroll_runs
         (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
          input_register_id, input_register_version, status, prepared_by, locked_at, version)
       VALUES ($1, $2, $3, 1, 'regular', false, $4, 1, 'locked', $5, now(), 1) RETURNING id`,
      [f.scope.tenantId, f.scope.organizationId, fp.id, f.registerId, f.users.finance1.id],
    );
    const p = await q<{ id: string }>(
      `INSERT INTO app.payslips
         (tenant_id, organization_id, run_id, employee_id, gross, deductions, net, status)
       VALUES ($1, $2, $3, $4, 51000.00, 5100.00, 45900.00, 'final') RETURNING id`,
      [f.scope.tenantId, f.scope.organizationId, run.id, f.employees.a],
    );
    return { runId: run.id, payslipId: p.id };
  });
}

async function publish(
  user: User,
  runId: string,
  body: Record<string, unknown>,
  key = randomUUID(),
) {
  as(user);
  return request(baseUrl)
    .post(`/v1/payroll/runs/${runId}/payslips/publish`)
    .set('Idempotency-Key', key)
    .send(body);
}

async function unpublish(
  user: User,
  runId: string,
  body: Record<string, unknown>,
  key = randomUUID(),
) {
  as(user);
  return request(baseUrl)
    .post(`/v1/payroll/runs/${runId}/payslips/unpublish`)
    .set('Idempotency-Key', key)
    .send(body);
}

async function auditRows(scope: TxScope, action?: string) {
  const filter = action === undefined ? '' : ` AND action = '${action}'`;
  const { rows } = await ownerPool.query<{ action: string; entity_id: string; meta: unknown }>(
    `SELECT action, entity_id, meta FROM audit.audit_events WHERE tenant_id = $1${filter} ORDER BY id`,
    [scope.tenantId],
  );
  return rows;
}

async function countRows(scope: TxScope, table: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`,
    [scope.tenantId],
  );
  return Number(rows[0]?.n ?? 0);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 4 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });
  audit = new AuditService(db);
  const directory = {
    emailOf: (userId: string) => Promise.resolve(emails.get(userId) ?? null),
  } as unknown as UserDirectory;
  queueAdd = vi.fn().mockResolvedValue({ id: 'job' });
  queueAddBulk = vi.fn().mockResolvedValue([]);
  const fakeQueue = {
    add: queueAdd,
    addBulk: queueAddBulk,
    getJob: vi.fn().mockResolvedValue(undefined),
  };
  notify = new NotifyService(
    db,
    { WORKSPACE_PUBLIC_URL: 'https://app.example.com' } as CoreConfig,
    directory,
    fakeQueue as never,
  );
  events = new EventsService();
  const fakeRunsCaller = new PayrollRunsCaller();
  fakeRunsCaller.current = () => caller.current();
  runs = new PayrollRunsService(
    db,
    fakeRunsCaller,
    audit,
    {} as ApprovalsService,
    {} as LedgerService,
    {} as PayrollInputsPort,
    {} as PayrollCalculator,
    fakeQueue as never,
  );
  const fakeCaller = new PayslipsCaller();
  fakeCaller.current = () => caller.current();
  void nudgeMany;
  payslips = new PayslipsService(
    db,
    fakeCaller,
    runs,
    audit,
    notify,
    events,
    {} as DocumentsService,
    new PayslipRenderNudge(fakeQueue as never),
  );
  const fakeVerifier = {} as unknown as JwtVerifier;
  const moduleRef = await Test.createTestingModule({
    controllers: [PayslipsController, MyPayslipsController],
    providers: [
      { provide: DB, useValue: db },
      { provide: PayslipsService, useValue: payslips },
      { provide: JwtVerifier, useValue: fakeVerifier },
      { provide: STEP_UP_MAX_AGE_SECONDS, useValue: 300 },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  app.useGlobalGuards(new RouteGrantGuard(app.get(Reflector)));
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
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
    const targets = [context.getHandler(), context.getClass()];
    const action = this.reflector.getAllAndOverride<Permission | undefined>(CAN_KEY, targets);
    if (action === undefined) {
      const any = this.reflector.getAllAndOverride<boolean | undefined>(
        ANY_AUTHENTICATED_KEY,
        targets,
      );
      if (any === true) return true;
      throw refused('no_permission');
    }
    const decision = can(principalNow(), action);
    if (!decision.allowed) throw refused(decision.reason);
    return true;
  }
}

const refused = (reason: DenyReason) =>
  new ForbiddenException({ code: 'forbidden', reason, message: 'Forbidden' });

describe('payslips publication and lists (F31)', () => {
  it('I1 publish needs a locked run and the version', async () => {
    const f = await seedCompany({ books: 'live' });
    const extra = async (status: string, runVersion: number): Promise<string> => {
      const row = await inTx(ownerPool, f.scope, (c) =>
        c.query<{ id: string }>(
          `INSERT INTO app.payroll_runs
             (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
              input_register_id, input_register_version, status, prepared_by, locked_at, version)
           VALUES ($1, $2, $3, $4, 'off_cycle', false, $5, 1, $6, $7, $8, 3) RETURNING id`,
          [
            f.scope.tenantId,
            f.scope.organizationId,
            f.fiscalPeriodId,
            runVersion,
            f.registerId,
            status,
            f.users.finance1.id,
            status === 'locked' || status === 'superseded' ? new Date().toISOString() : null,
          ],
        ),
      );
      return row.rows[0]!.id;
    };
    for (const status of ['calculated', 'superseded']) {
      const runId = await extra(status, status === 'calculated' ? 2 : 3);
      const res = await publish(f.users.founder2, runId, { expectedVersion: 3, notify: true });
      expect(res.status).toBe(409);
      expect(errorOf(res.body).code).toBe('payroll_run_not_locked');
    }
    const conflict = await publish(f.users.founder2, f.runId, {
      expectedVersion: 2,
      notify: true,
    });
    expect(conflict.status).toBe(409);
    expect(errorOf(conflict.body).code).toBe('conflict');
    const missing = await publish(f.users.founder2, randomUUID(), {
      expectedVersion: 3,
      notify: true,
    });
    expect(missing.status).toBe(404);
    expect(errorOf(missing.body).code).toBe('not_found');
  });

  it('I2 publish on a signed-off live company notifies each employee with no amount', async () => {
    const f = await seedCompany({ books: 'live' });
    queueAddBulk.mockClear();
    nudgeMany.mockClear();
    const res = await publish(f.users.founder2, f.runId, { expectedVersion: 3, notify: true });
    expect(res.status).toBe(200);
    const body = PayrollRunDetailDtoSchema.parse(res.body);
    expect(body.publishedCount).toBe(3);
    expect(body.version).toBe(4);

    const pays = await ownerPool.query<{
      id: string;
      status: string;
      published_by: string | null;
    }>('SELECT id, status, published_by FROM app.payslips WHERE run_id = $1', [f.runId]);
    expect(pays.rows).toHaveLength(3);
    for (const row of pays.rows) {
      expect(row.status).toBe('published');
      expect(row.published_by).toBe(f.users.founder2.id);
    }

    const notifications = await ownerPool.query<{
      user_id: string;
      title: string;
      body: string;
      link: string;
      dedupe_key: string;
    }>(
      'SELECT user_id, title, body, link, dedupe_key FROM app.notifications WHERE tenant_id = $1',
      [f.scope.tenantId],
    );
    expect(notifications.rows).toHaveLength(2);
    expect(new Set(notifications.rows.map((r) => r.user_id))).toEqual(
      new Set([f.users.empA.id, f.users.empC.id]),
    );
    for (const row of notifications.rows) {
      expect(row.title).toBe('Your payslip is ready');
      expect(row.body).toContain(PERIOD);
      expect(row.link).toBe('/me/payslips');
      const payslipId = row.user_id === f.users.empA.id ? f.payslips.a : f.payslips.c;
      expect(row.dedupe_key).toBe(`payslip:${payslipId}:published`);
    }

    const outbox = await ownerPool.query<{
      template: string;
      subject: string;
      body_text: string;
      body_html: string | null;
      to_user_id: string | null;
    }>(
      'SELECT template, subject, body_text, body_html, to_user_id FROM app.outbox WHERE tenant_id = $1',
      [f.scope.tenantId],
    );
    expect(outbox.rows).toHaveLength(2);
    for (const row of outbox.rows) {
      expect(row.template).toBe('payroll.payslip_ready');
    }

    const eventsRows = await ownerPool.query<{
      type: string;
      entity_id: string;
      payload: Record<string, unknown>;
    }>('SELECT type, entity_id, payload FROM app.domain_events WHERE tenant_id = $1', [
      f.scope.tenantId,
    ]);
    expect(eventsRows.rows).toHaveLength(3);
    for (const row of eventsRows.rows) {
      expect(row.type).toBe('payslip.published');
      expect(Object.keys(row.payload).sort()).toEqual(['payslipId', 'periodName']);
    }

    const auditPublished = await auditRows(f.scope, 'payroll.payslip.published');
    expect(auditPublished).toHaveLength(3);

    const amounts = ['50000', '45000', '40000', '36000', '30000', '27000'];
    const eventText = JSON.stringify(eventsRows.rows);
    const auditText = JSON.stringify(auditPublished.map((r) => r.meta));
    const noticeText = JSON.stringify(notifications.rows);
    const mailText = JSON.stringify(outbox.rows.map((r) => [r.subject, r.body_text, r.body_html]));
    for (const text of [eventText, auditText, noticeText, mailText]) {
      for (const amount of amounts) expect(text).not.toContain(amount);
    }

    expect(queueAddBulk).toHaveBeenCalledTimes(1);
    const jobs = queueAddBulk.mock.calls[0]![0] as {
      opts: { jobId: string };
      data: { payslipId: string };
    }[];
    expect(jobs).toHaveLength(3);
    const payIds = new Set([f.payslips.a, f.payslips.b, f.payslips.c]);
    for (const job of jobs) {
      expect(payIds.has(job.data.payslipId)).toBe(true);
      expect(job.opts.jobId).toBe(`payslip.render.one-${job.data.payslipId}`);
    }

    const outboxBefore = await countRows(f.scope, 'app.outbox');
    const second = await seedSecondRun(f);
    const run2 = await publish(f.users.founder2, second.runId, {
      expectedVersion: 1,
      notify: false,
    });
    expect(run2.status).toBe(200);
    const afterCount = await countRows(f.scope, 'app.outbox');
    expect(afterCount).toBe(outboxBefore);
    const allNotices = await ownerPool.query<{ dedupe_key: string }>(
      'SELECT dedupe_key FROM app.notifications WHERE tenant_id = $1',
      [f.scope.tenantId],
    );
    expect(
      allNotices.rows.some((r) => r.dedupe_key === `payslip:${second.payslipId}:published`),
    ).toBe(true);
  });

  it('I3 trial books cannot publish', async () => {
    const cases: {
      name: string;
      make: () => Promise<Fixture>;
      extra?: (f: Fixture) => Promise<void>;
    }[] = [
      {
        name: 'a trial run of company T',
        make: () => seedCompany({ books: 'trial', example: true, trialRun: true }),
      },
      {
        name: 'books in trial',
        make: () => seedCompany({ books: 'trial' }),
      },
      {
        name: 'no books row',
        make: () => seedCompany({ books: 'none' }),
      },
      {
        name: 'EXAMPLE_CONFIG exception',
        make: () => seedCompany({ books: 'live' }),
        extra: async (f) => {
          await inTx(ownerPool, f.scope, (c) =>
            c.query(
              `INSERT INTO app.payroll_exceptions
                 (tenant_id, organization_id, run_id, code, severity)
               VALUES ($1, $2, $3, 'EXAMPLE_CONFIG', 'warns')`,
              [f.scope.tenantId, f.scope.organizationId, f.runId],
            ),
          );
        },
      },
    ];
    for (const testCase of cases) {
      const f = await testCase.make();
      await testCase.extra?.(f);
      const auditBefore = (await auditRows(f.scope)).length;
      const res = await publish(f.users.founder2, f.runId, { expectedVersion: 3, notify: true });
      expect(res.status, testCase.name).toBe(409);
      expect(errorOf(res.body).code, testCase.name).toBe('payroll_run_trial');
      const statuses = await ownerPool.query<{ status: string; version: number }>(
        `SELECT p.status, r.version FROM app.payslips p JOIN app.payroll_runs r ON r.id = p.run_id WHERE p.run_id = $1`,
        [f.runId],
      );
      for (const row of statuses.rows) {
        expect(row.status, testCase.name).toBe('final');
        expect(row.version, testCase.name).toBe(3);
      }
      expect(await countRows(f.scope, 'app.notifications'), testCase.name).toBe(0);
      expect(await countRows(f.scope, 'app.domain_events'), testCase.name).toBe(0);
      expect((await auditRows(f.scope)).length, testCase.name).toBe(auditBefore);
    }
  });

  it('I4 the preparer cannot publish', async () => {
    const f = await seedCompany({ books: 'live' });
    f.users.finance1.grants.set('payroll.payslip.publish', 'all');
    const res = await publish(f.users.finance1, f.runId, { expectedVersion: 3, notify: true });
    expect(res.status).toBe(403);
    expect(errorOf(res.body).reason).toBe('separation_of_duties');
    const pays = await ownerPool.query<{ status: string }>(
      'SELECT status FROM app.payslips WHERE run_id = $1',
      [f.runId],
    );
    for (const row of pays.rows) expect(row.status).toBe('final');
    expect(await countRows(f.scope, 'app.notifications')).toBe(0);
    expect(await countRows(f.scope, 'app.domain_events')).toBe(0);
  });

  it('I5 publishing twice', async () => {
    const f = await seedCompany({ books: 'live' });
    queueAddBulk.mockClear();
    const key = randomUUID();
    const first = await publish(
      f.users.founder2,
      f.runId,
      { expectedVersion: 3, notify: true },
      key,
    );
    expect(first.status).toBe(200);
    expect(queueAddBulk).toHaveBeenCalledTimes(1);
    const second = await publish(f.users.founder2, f.runId, {
      expectedVersion: 4,
      notify: true,
    });
    expect(second.status).toBe(409);
    expect(errorOf(second.body).code).toBe('invalid_transition');
    const noticesBefore = await countRows(f.scope, 'app.notifications');
    const replay = await publish(
      f.users.founder2,
      f.runId,
      { expectedVersion: 3, notify: true },
      key,
    );
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    expect(await countRows(f.scope, 'app.notifications')).toBe(noticesBefore);
    expect(queueAddBulk).toHaveBeenCalledTimes(1);
  });

  it('I6 unpublish hides a payslip at once', async () => {
    const f = await seedCompany({ books: 'live' });
    const first = await publish(f.users.founder2, f.runId, { expectedVersion: 3, notify: false });
    expect(first.status).toBe(200);
    let version = PayrollRunDetailDtoSchema.parse(first.body).version;

    const documentId = await inTx(ownerPool, f.scope, async (c) => {
      const doc = await c.query<{ id: string }>(
        `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id, created_by)
         VALUES ($1, $2, 'payslip', $3, $4) RETURNING id`,
        [f.scope.tenantId, f.scope.organizationId, f.payslips.a, f.users.founder1.id],
      );
      await c.query('UPDATE app.payslips SET document_id = $1 WHERE id = $2', [
        doc.rows[0]!.id,
        f.payslips.a,
      ]);
      return doc.rows[0]!.id;
    });

    const unA = await unpublish(f.users.founder2, f.runId, {
      expectedVersion: version,
      reason: 'Wrong month',
      payslipIds: [f.payslips.a],
    });
    expect(unA.status).toBe(200);
    version = PayrollRunDetailDtoSchema.parse(unA.body).version;
    const rowA = await ownerPool.query<{
      status: string;
      unpublished_at: Date | null;
      unpublish_reason: string | null;
      document_id: string | null;
    }>(
      'SELECT status, unpublished_at, unpublish_reason, document_id FROM app.payslips WHERE id = $1',
      [f.payslips.a],
    );
    expect(rowA.rows[0]!.status).toBe('unpublished');
    expect(rowA.rows[0]!.unpublished_at).not.toBeNull();
    expect(rowA.rows[0]!.unpublish_reason).toBe('Wrong month');
    expect(rowA.rows[0]!.document_id).toBe(documentId);

    as(f.users.empA);
    const mine = await request(baseUrl).get('/v1/me/payslips');
    expect(mine.status).toBe(200);
    expect(mine.body).toEqual([]);

    const unAudit = await auditRows(f.scope, 'payroll.payslip.unpublished');
    expect(unAudit).toHaveLength(1);
    expect(unAudit[0]!.entity_id).toBe(f.payslips.a);
    expect((unAudit[0]!.meta as { reason?: string }).reason).toBe('Wrong month');

    const other = await seedSecondRun(f);
    const otherRun = await unpublish(f.users.founder2, f.runId, {
      expectedVersion: version,
      reason: 'Wrong month',
      payslipIds: [other.payslipId],
    });
    expect(otherRun.status).toBe(404);
    expect(errorOf(otherRun.body).code).toBe('not_found');

    const unB = await unpublish(f.users.founder2, f.runId, {
      expectedVersion: version,
      reason: 'Wrong month',
      payslipIds: [f.payslips.b],
    });
    expect(unB.status).toBe(200);
    version = PayrollRunDetailDtoSchema.parse(unB.body).version;
    const againB = await unpublish(f.users.founder2, f.runId, {
      expectedVersion: version,
      reason: 'Wrong month',
      payslipIds: [f.payslips.b],
    });
    expect(againB.status).toBe(409);
    expect(errorOf(againB.body).code).toBe('invalid_transition');
    expect(errorOf(againB.body).message).toContain('unpublished');

    const badReason = await unpublish(f.users.founder2, f.runId, {
      expectedVersion: version,
      reason: '',
      payslipIds: [f.payslips.a],
    });
    expect(badReason.status).toBe(400);

    const republished = await publish(f.users.founder2, f.runId, {
      expectedVersion: version,
      notify: false,
    });
    expect(republished.status).toBe(200);
    const nowA = await ownerPool.query<{ status: string }>(
      'SELECT status FROM app.payslips WHERE id = $1',
      [f.payslips.a],
    );
    expect(nowA.rows[0]!.status).toBe('published');
    const notices = await ownerPool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.notifications WHERE tenant_id = $1 AND user_id = $2',
      [f.scope.tenantId, f.users.empA.id],
    );
    expect(Number(notices.rows[0]!.n)).toBe(1);
  });

  it('I7 payslip list for payroll staff', async () => {
    const f = await seedCompany({ books: 'live' });
    const pub = await publish(f.users.founder2, f.runId, { expectedVersion: 3, notify: false });
    expect(pub.status).toBe(200);

    as(f.users.founder1);
    const list = await request(baseUrl).get(`/v1/payroll/payslips?runId=${f.runId}`);
    expect(list.status).toBe(200);
    expect(list.headers['x-total-count']).toBe('3');
    expect(list.body).toHaveLength(3);
    for (const raw of list.body as unknown[]) {
      const row = PayslipRowDtoSchema.parse(raw);
      expect(row.status).toBe('published');
      expect(row.periodName).toBe(PERIOD);
      expect(row.employeeName.length).toBeGreaterThan(0);
    }

    as(f.users.founder1);
    const filtered = await request(baseUrl).get('/v1/payroll/payslips?q=Alpha');
    expect(filtered.status).toBe(200);
    const filteredRows = PayslipRowDtoSchema.array().parse(filtered.body);
    expect(filteredRows).toHaveLength(1);
    expect(filteredRows[0]!.employeeName).toBe('Alpha Rao');

    as(f.users.runReader);
    const reader = await request(baseUrl).get('/v1/payroll/payslips');
    expect(reader.status).toBe(200);

    as(f.users.clerk1);
    expect((await request(baseUrl).get('/v1/payroll/payslips')).status).toBe(403);
    as(f.users.empA);
    expect((await request(baseUrl).get('/v1/payroll/payslips')).status).toBe(403);
  });

  it('I8 my payslips lists only my published ones of locked runs', async () => {
    const f = await seedCompany({ books: 'live' });
    await publish(f.users.founder2, f.runId, { expectedVersion: 3, notify: false });

    as(f.users.empA);
    const mineA = await request(baseUrl).get('/v1/me/payslips');
    expect(mineA.status).toBe(200);
    const mineARows = MyPayslipDtoSchema.array().parse(mineA.body);
    expect(mineARows).toHaveLength(1);
    expect(mineARows[0]).toMatchObject({
      id: f.payslips.a,
      periodName: PERIOD,
      periodEnd: PERIOD_END,
      gross: '50000.00',
      net: '45000.00',
      documentReady: false,
      paid: false,
    });

    as(f.users.empC);
    const mineC = await request(baseUrl).get('/v1/me/payslips');
    const mineCRows = MyPayslipDtoSchema.array().parse(mineC.body);
    expect(mineCRows).toHaveLength(1);
    expect(mineCRows[0]!.id).toBe(f.payslips.c);
    expect(mineCRows[0]!.net).toBe('27000.00');

    as(f.users.noEmp);
    const noEmp = await request(baseUrl).get('/v1/me/payslips');
    expect(noEmp.status).toBe(200);
    expect(noEmp.body).toEqual([]);

    as(f.users.founder1);
    const founder = await request(baseUrl).get('/v1/me/payslips');
    expect(founder.body).toEqual([]);

    await inTx(ownerPool, f.scope, (c) =>
      c.query(`UPDATE app.payroll_runs SET status = 'superseded' WHERE id = $1`, [f.runId]),
    );
    as(f.users.empA);
    const afterSupersede = await request(baseUrl).get('/v1/me/payslips');
    expect(afterSupersede.body).toEqual([]);
  });

  it('I9 paid comes from payslips.paid_payout_id without a test-only setter', async () => {
    const f = await seedCompany({ books: 'live' });
    await publish(f.users.founder2, f.runId, { expectedVersion: 3, notify: false });
    await inTx(ownerPool, f.scope, async (c) => {
      const { rows: bankRows } = await c.query<{ id: string }>(
        `INSERT INTO app.company_bank_accounts (tenant_id, organization_id, name, bank_name, last4, currency)
         VALUES ($1, $2, 'Payroll Bank', 'Nabil Bank', '1234', 'NPR') RETURNING id`,
        [f.scope.tenantId, f.scope.organizationId],
      );
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO app.payouts
           (tenant_id, organization_id, payee_kind, employee_id, payroll_run_id, method, from_bank_account_id, currency, amount, paid_on, status, recorded_by)
         VALUES ($1, $2, 'employee', $3, $4, 'bank_transfer', $5, 'NPR', '45000.00', $6, 'recorded', $7)
         RETURNING id`,
        [
          f.scope.tenantId,
          f.scope.organizationId,
          f.employees.a,
          f.runId,
          bankRows[0]!.id,
          PERIOD_END,
          f.users.finance1.id,
        ],
      );
      await c.query(
        `INSERT INTO app.payout_lines
           (tenant_id, organization_id, payout_id, line_no, source_kind, payslip_id, amount)
         VALUES ($1, $2, $3, 1, 'payslip', $4, '45000.00')`,
        [f.scope.tenantId, f.scope.organizationId, rows[0]!.id, f.payslips.a],
      );
      await c.query(
        `UPDATE app.payouts
            SET status = 'confirmed', number = 'PV-2083-0001', seq = 1, fiscal_year = '2083/84',
                fx_rate = '1.000000', amount_npr = '45000.00', confirmed_by = $1, confirmed_at = now()
          WHERE id = $2`,
        [f.users.finance2.id, rows[0]!.id],
      );
      await c.query(`UPDATE app.payslips SET paid_payout_id = $1 WHERE id = $2`, [
        rows[0]!.id,
        f.payslips.a,
      ]);
    });
    as(f.users.empA);
    const a = await request(baseUrl).get('/v1/me/payslips');
    expect(MyPayslipDtoSchema.array().parse(a.body)[0]!.paid).toBe(true);
    as(f.users.empC);
    const c = await request(baseUrl).get('/v1/me/payslips');
    expect(MyPayslipDtoSchema.array().parse(c.body)[0]!.paid).toBe(false);
  });

  it('W1 the payslip tile on My work shows the newest month without an amount', async () => {
    const f = await seedCompany({ books: 'live' });
    await publish(f.users.founder2, f.runId, { expectedVersion: 3, notify: false });
    const work = new WorkSummaryService(db, new ReportingLineService(), {} as ApprovalsService);
    work.registerProvider(new PayslipsWorkProvider(db));

    as(f.users.empA);
    const tiles = await work.tilesFor(principalNow(), f.employees.a);
    const tile = tiles.find((t) => t.key === 'payslips');
    expect(tile).toBeDefined();
    expect(tile!.headline).toBe(`Latest: ${PERIOD}`);
    expect(tile!.links).toEqual([{ label: 'Open payslips', href: '/me/payslips' }]);
    const tileText = JSON.stringify(tile);
    for (const amount of ['50000', '45000', '40000', '36000', '30000', '27000']) {
      expect(tileText).not.toContain(amount);
    }

    const none = await work.tilesFor(principalNow(), f.employees.d);
    const noneTile = none.find((t) => t.key === 'payslips');
    expect(noneTile).toBeDefined();
    expect(noneTile!.lines).toEqual(['No payslips yet.']);

    as(f.users.clerk1);
    const noGrant = await work.tilesFor(principalNow(), f.employees.a);
    expect(noGrant.some((t) => t.key === 'payslips')).toBe(false);
  });
});
