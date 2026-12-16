// Integration tests of the payslip file route (P7 unit F31, tests F1 to F6) on real Postgres, real documents storage
// on a temporary directory and the real documents service (two instances: API policy mode 'api', worker policy mode
// 'worker'). Faked: request caller, authz guard via real can(), the ID-token verifier, the PDF renderer, queue.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/payslips/my-payslips.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ErrorBodySchema,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  ForbiddenException,
  NotFoundException,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { TenantRunner } from '../../../platform/db/tenant-run';
import type { TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';
import type { ApprovalsService } from '../../approvals/requests.service';
import type { LedgerService } from '../../ledger/ledger.service';
import type { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import type { PayrollCalculator } from '../runs/payroll-calculator';
import { PayrollRunsCaller } from '../runs/payroll-runs.caller';
import { PayrollRunsService } from '../runs/payroll-runs.service';
import { MyPayslipsController } from './my-payslips.controller';
import { drizzlePayslipHeadLoader, PayslipDocumentOwnerPolicy } from './payslip-owner.policy';
import { PayslipRenderNudge } from './payslip-render.nudge';
import { PayslipRenderSweeper } from './payslip-render.sweeper';
import { PayslipsCaller, PayslipsService } from './payslips.service';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  Buffer.alloc(200, 0x20),
]);
const FRESH = 'fresh.token.value';
const STALE = 'stale.token.value';
const OTHER = 'other.token.value';

class MemoryStore implements LinkStore {
  private readonly keys = new Set<string>();
  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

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
    clerk1: User;
    empA: User;
    empC: User;
    noEmp: User;
  };
  payslips: { a: string; b: string; c: string; otherRun: string };
  runId: string;
  documentId: string;
  versionId: string;
}

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let app: INestApplication;
let baseUrl: string;
let storageRoot: string;
let apiDocs: DocumentsService;
let workerDocs: DocumentsService;
let sweeper: PayslipRenderSweeper;
let payslips: PayslipsService;
let runs: PayrollRunsService;
let f: Fixture;
const emails = new Map<string, string>();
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
      ['bos.actor_id', 'system:my-payslips-test'],
      ['bos.correlation_id', `my-payslips-test:${randomUUID()}`],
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

async function seedCompany(): Promise<Fixture> {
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
  const users = {
    founder1: await makeUser('founder'),
    founder2: await makeUser('founder'),
    finance1: await makeUser('finance'),
    clerk1: await makeUser('sales', clerkGrants),
    empA: await makeUser('sales', empGrants),
    empC: await makeUser('sales', empGrants),
    noEmp: await makeUser('sales', empGrants),
  };
  const ids = await inTx(ownerPool, scope, async (c) => {
    const q = async <T extends Record<string, unknown>>(text: string, values: unknown[]) =>
      (await c.query<T>(text, values)).rows[0]!;
    const doc = await q<{ id: string }>(
      `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id, created_by)
       VALUES ($1, $2, 'adviser_signoff', $3, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, randomUUID(), users.founder1.id],
    );
    const signoff = await q<{ id: string }>(
      `INSERT INTO app.adviser_signoffs
         (tenant_id, organization_id, area, adviser_name, signed_on, document_id, recorded_by)
       VALUES ($1, $2, 'payroll', 'Test Adviser', '2026-07-01', $3, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, doc.id, users.founder1.id],
    );
    await c.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, books_start_date)
       VALUES ($1, $2, 'live', now(), $3, '2026-07-17')`,
      [scope.tenantId, scope.organizationId, users.founder1.id],
    );
    const fy = await q<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const fp = await q<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, 1, 2083, 1, 'Shrawan 2082', '2026-07-17', '2026-08-16') RETURNING id`,
      [scope.tenantId, scope.organizationId, fy.id],
    );
    const ap = await q<{ id: string }>(
      `INSERT INTO app.attendance_periods
         (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
       VALUES ($1, $2, '2026-07-17', '2026-08-16', 2083, 1, 'locked', now(), $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, users.finance1.id],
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
       VALUES ($1, $2, $3, 1, 'regular', false, $4, 1, 'locked', $5, now(), 3) RETURNING id`,
      [scope.tenantId, scope.organizationId, fp.id, reg.id, users.finance1.id],
    );
    const component = async (code: string, kind: string, sort: number) => {
      const comp = await q<{ id: string }>(
        `INSERT INTO app.payroll_components (tenant_id, organization_id, code, name, kind, calc, sort)
         VALUES ($1, $2, $3, $3, $4, 'fixed', $5) RETURNING id`,
        [scope.tenantId, scope.organizationId, code, kind, sort],
      );
      const version = await q<{ id: string }>(
        `INSERT INTO app.payroll_component_versions
           (tenant_id, organization_id, component_id, effective_from, is_example, signoff_id, created_by)
         VALUES ($1, $2, $3, '2026-01-01', false, $4, $5) RETURNING id`,
        [scope.tenantId, scope.organizationId, comp.id, signoff.id, users.founder1.id],
      );
      return { compId: comp.id, versionId: version.id };
    };
    const basic = await component('BASIC', 'earning', 10);
    const tax = await component('TAX', 'deduction', 20);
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
    const run2 = await q<{ id: string }>(
      `INSERT INTO app.payroll_runs
         (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
          input_register_id, input_register_version, status, prepared_by, locked_at, version)
       VALUES ($1, $2, $3, 1, 'off_cycle', false, $4, 1, 'locked', $5, now(), 1) RETURNING id`,
      [scope.tenantId, scope.organizationId, fp.id, reg.id, users.finance1.id],
    );
    const otherRun = await payslip(run2.id, employees.a, '51000.00', '5100.00', '45900.00');
    return { runId: run.id, a: aId, b: bId, c: cId, otherRun };
  });
  return {
    scope,
    users,
    payslips: { a: ids.a, b: ids.b, c: ids.c, otherRun: ids.otherRun },
    runId: ids.runId,
    documentId: '',
    versionId: '',
  };
}

const signed = (user: User, path: string, token?: string) => {
  as(user);
  const req = request(baseUrl).get(path);
  return token === undefined ? req : req.set('x-bos-id-token', token);
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 4 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-my-payslips-'));
  const audit = new AuditService(db);
  const queue = {
    add: vi.fn().mockResolvedValue({ id: 'job' }),
    addBulk: vi.fn().mockResolvedValue([]),
    getJob: vi.fn().mockResolvedValue(undefined),
  };
  const buildDocs = (mode: 'api' | 'worker') => {
    const docs = new DocumentsService(
      db,
      new DiskStorageAdapter(storageRoot),
      new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
      queue as never,
      { assert: vi.fn() },
      { record: vi.fn().mockResolvedValue(undefined) },
    );
    docs.registerOwner(new PayslipDocumentOwnerPolicy(drizzlePayslipHeadLoader(db), mode));
    return docs;
  };
  apiDocs = buildDocs('api');
  workerDocs = buildDocs('worker');
  const tenants = new TenantRunner(db, drizzle({ client: ownerPool }));
  sweeper = new PayslipRenderSweeper(tenants, workerDocs, {
    htmlToPdf: () => Promise.resolve(PDF),
  });
  const directory = {
    emailOf: (userId: string) => Promise.resolve(emails.get(userId) ?? null),
  } as unknown as UserDirectory;
  const notify = new NotifyService(
    db,
    { WORKSPACE_PUBLIC_URL: 'https://app.example.com' } as CoreConfig,
    directory,
    queue as never,
  );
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
    queue as never,
  );
  const fakeCaller = new PayslipsCaller();
  fakeCaller.current = () => caller.current();
  payslips = new PayslipsService(
    db,
    fakeCaller,
    runs,
    audit,
    notify,
    new EventsService(),
    apiDocs,
    new PayslipRenderNudge(queue as never),
  );
  const fakeVerifier = {
    verifyIdToken: (raw: string) => {
      if (raw === FRESH) {
        return Promise.resolve({ auth_time: Math.floor(Date.now() / 1000) - 60 });
      }
      if (raw === STALE) {
        return Promise.resolve({ auth_time: Math.floor(Date.now() / 1000) - 400 });
      }
      return Promise.reject(new Error('bad token'));
    },
  } as unknown as JwtVerifier;
  const moduleRef = await Test.createTestingModule({
    controllers: [MyPayslipsController],
    providers: [
      { provide: DB, useValue: db },
      { provide: PayslipsService, useValue: payslips },
      { provide: JwtVerifier, useValue: fakeVerifier },
      { provide: STEP_UP_MAX_AGE_SECONDS, useValue: 300 },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.use((req: { auth?: unknown }, _res: unknown, next: () => void) => {
    req.auth = { userId: current.user.id };
    next();
  });
  app.useGlobalFilters(new ErrorBodyFilter());
  app.useGlobalGuards(new RouteGrantGuard(app.get(Reflector)));
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await rm(storageRoot, { recursive: true, force: true });
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  f = await seedCompany();
  as(f.users.founder2);
  const res = await payslips.publish(f.runId, { expectedVersion: 3, notify: false }, randomUUID());
  expect(res.publishedCount).toBe(3);
  expect(await sweeper.renderOne(f.scope, f.payslips.a)).toBe('rendered');
  const doc = await ownerPool.query<{ document_id: string }>(
    'SELECT document_id FROM app.payslips WHERE id = $1',
    [f.payslips.a],
  );
  f.documentId = doc.rows[0]!.document_id;
  const version = await ownerPool.query<{ id: string }>(
    `SELECT id FROM app.document_versions WHERE document_id = $1 ORDER BY version DESC LIMIT 1`,
    [f.documentId],
  );
  f.versionId = version.rows[0]!.id;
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

describe('payslip file route (F31)', () => {
  it('F1 the payslip file needs a fresh sign-in under every option of card A-11', async () => {
    const allPayroll = new Map<Permission, Scope>();
    for (const [key, scope] of grantsOf('founder')) {
      if (key.startsWith('payroll.')) allPayroll.set(key, scope);
    }
    const options: { name: string; grants: Map<Permission, Scope> }[] = [
      {
        name: 'a need to know',
        grants: new Map<Permission, Scope>([
          ['payroll.payslip.read', 'own'],
          ['payroll.salary.read', 'all'],
        ]),
      },
      { name: 'b tighter', grants: new Map<Permission, Scope>([['payroll.payslip.read', 'own']]) },
      { name: 'c open', grants: allPayroll },
    ];
    for (const option of options) {
      f.users.empA.grants = option.grants;
      const path = `/v1/me/payslips/${f.payslips.a}/document`;
      const none = await signed(f.users.empA, path);
      expect(none.status, option.name).toBe(401);
      expect(errorOf(none.body).code, option.name).toBe('step_up_required');
      const stale = await signed(f.users.empA, path, STALE);
      expect(stale.status, option.name).toBe(401);
      const other = await signed(f.users.empA, path, OTHER);
      expect(other.status, option.name).toBe(401);
      const fresh = await signed(f.users.empA, path, FRESH);
      expect(fresh.status, option.name).toBe(200);
      expect(fresh.headers['content-type'], option.name).toContain('application/pdf');
      expect(Buffer.from(fresh.body as Buffer).equals(PDF), option.name).toBe(true);
    }
  });

  it('F2 the payslip file is never cached and is audited', async () => {
    as(f.users.empA);
    const res = await request(baseUrl)
      .get(`/v1/me/payslips/${f.payslips.a}/document`)
      .set('x-bos-id-token', FRESH)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(String(res.headers['cache-control'])).toContain('no-store');
    expect(String(res.headers['x-content-type-options'])).toBe('nosniff');
    expect(String(res.headers['content-disposition'])).toMatch(/^attachment/);
    expect(Buffer.from(res.body as Buffer).equals(PDF)).toBe(true);

    const rows = await ownerPool.query<{
      action: string;
      entity_id: string;
      actor_id: string;
      meta: unknown;
    }>(
      `SELECT action, entity_id, actor_id, meta FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'payroll.payslip.downloaded'`,
      [f.scope.tenantId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.entity_id).toBe(f.payslips.a);
    expect(rows.rows[0]!.actor_id).toBe(f.users.empA.id);
    const metaText = JSON.stringify(rows.rows[0]!.meta);
    for (const amount of ['50000', '45000']) expect(metaText).not.toContain(amount);
  });

  it("F3 another person's payslip file is a 404", async () => {
    const pathA = `/v1/me/payslips/${f.payslips.a}/document`;
    const cAsksA = await signed(f.users.empC, pathA, FRESH);
    expect(cAsksA.status).toBe(404);
    expect(errorOf(cAsksA.body).code).toBe('not_found');

    const founderAsksA = await signed(f.users.founder1, pathA, FRESH);
    expect(founderAsksA.status).toBe(404);

    const otherTenant = await createTenantWithEntity(appPool);
    const { userId: otherFounderId } = await createStaffUser(appPool, {
      tenantId: otherTenant.tenantId,
      organizationId: otherTenant.organizationId,
      idpOrgId: otherTenant.idpOrgId,
      roleKeys: ['founder'],
    });
    const otherFounder: User = {
      id: otherFounderId,
      role: 'founder',
      scope: { tenantId: otherTenant.tenantId, organizationId: otherTenant.organizationId },
      grants: grantsOf('founder'),
    };
    const wrongTenant = await signed(otherFounder, pathA, FRESH);
    expect(wrongTenant.status).toBe(404);

    const aAsksB = await signed(f.users.empA, `/v1/me/payslips/${f.payslips.b}/document`, FRESH);
    expect(aAsksB.status).toBe(404);

    const aAsksFinal = await signed(
      f.users.empA,
      `/v1/me/payslips/${f.payslips.otherRun}/document`,
      FRESH,
    );
    expect(aAsksFinal.status).toBe(404);

    const aAsksRandom = await signed(
      f.users.empA,
      `/v1/me/payslips/${randomUUID()}/document`,
      FRESH,
    );
    expect(aAsksRandom.status).toBe(404);

    const noHeader = await signed(f.users.empC, pathA);
    expect(noHeader.status).toBe(401);
  });

  it('F4 a payslip file being prepared is a 409', async () => {
    const g = await seedCompany();
    as(g.users.founder2);
    await payslips.publish(g.runId, { expectedVersion: 3, notify: false }, randomUUID());
    const path = `/v1/me/payslips/${g.payslips.a}/document`;
    const notRendered = await signed(g.users.empA, path, FRESH);
    expect(notRendered.status).toBe(409);
    expect(errorOf(notRendered.body).code).toBe('payslip_document_pending');

    const docId = await inTx(ownerPool, g.scope, async (c) => {
      const doc = await c.query<{ id: string }>(
        `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id, created_by)
         VALUES ($1, $2, 'payslip', $3, $4) RETURNING id`,
        [g.scope.tenantId, g.scope.organizationId, g.payslips.a, g.users.founder1.id],
      );
      const documentId = doc.rows[0]!.id;
      const versionId = randomUUID();
      await c.query(
        `INSERT INTO app.document_versions
           (id, tenant_id, organization_id, document_id, version, filename, declared_mime,
            size_bytes, storage_key, status)
         VALUES ($1, $2, $3, $4, 1, 'payslip.pdf', 'application/pdf', 100, $5, 'awaiting_content')`,
        [
          versionId,
          g.scope.tenantId,
          g.scope.organizationId,
          documentId,
          `${g.scope.tenantId}/${versionId}`,
        ],
      );
      await c.query('UPDATE app.payslips SET document_id = $1 WHERE id = $2', [
        documentId,
        g.payslips.a,
      ]);
      return documentId;
    });
    expect(docId.length).toBeGreaterThan(0);
    const awaiting = await signed(g.users.empA, path, FRESH);
    expect(awaiting.status).toBe(409);
    expect(errorOf(awaiting.body).code).toBe('payslip_document_pending');
  });

  it('F5 generic document routes never serve a payslip file', async () => {
    as(f.users.founder1);
    const workerGet = vi.spyOn(workerDocs, 'get');
    const workerLink = vi.spyOn(workerDocs, 'issueLink');
    await expect(apiDocs.get(f.scope, f.documentId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(apiDocs.issueLink(f.scope, f.versionId, f.documentId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(workerGet).not.toHaveBeenCalled();
    expect(workerLink).not.toHaveBeenCalled();
  });

  it('F6 my payslip routes need the key', async () => {
    as(f.users.clerk1);
    const list = await request(baseUrl).get('/v1/me/payslips');
    expect(list.status).toBe(403);
    const doc = await request(baseUrl).get(`/v1/me/payslips/${f.payslips.a}/document`);
    expect(doc.status).toBe(403);
  });
});
