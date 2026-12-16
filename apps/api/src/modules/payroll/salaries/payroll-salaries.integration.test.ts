// Integration tests of salary structures and protected salaries (P7 unit F29; tests I1 to I13, L1 to L6) on a real
// Postgres. Real: every migration, queries as bos_app, the controller behind the production body parser, error filter
// and guards, SalaryStructuresService, EmployeeSalariesService, EmployeeSalaryChangeSubject, the real ApprovalsService
// with the employee_salary_change workflow published, the real NotifyService (rows in app.notifications), audit
// triggers and audit.record(). Faked: the request context and authz.assert (which still runs the real pure can() on a
// fake principal holding the role's DEFAULT grants, plus the payroll.salary grants the test gives finance1).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/salaries/payroll-salaries.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_ROLE_PERMISSIONS,
  EmployeeSalaryDtoSchema,
  EmployeeSalaryHistoryDtoSchema,
  ErrorBodySchema,
  PayrollEmployeeRowDtoSchema,
  SalaryStructureDtoSchema,
  type EmployeeSalaryDto,
  type EmployeeSalaryHistoryDto,
  type PayrollEmployeeRowDto,
  type Permission,
  type RoleKey,
  type SalaryStructureDto,
  type Scope,
  type WorkflowSpec,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../../app.setup';
import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';
import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../employees/structure/structure-read.service';
import { PayrollLockedCheck } from '../config/payroll-locked-check';
import { EmployeeSalariesService } from './employee-salaries.service';
import { EmployeeSalaryChangeSubject } from './employee-salary-change.subject';
import { EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC } from './employee-salaries.rules';
import { PayrollSalariesCaller } from './payroll-salaries.caller';
import { PayrollSalariesController } from './payroll-salaries.controller';
import { SalaryStructuresService } from './salary-structures.service';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

const AMOUNT = '123456.78';
const now = new Date('2026-11-21T04:00:00Z');
const DOCUMENT_TYPE = 'employee_salary_change';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let app: INestApplication;
let baseUrl: string;
let lockedCheck: PayrollLockedCheck;
let approvals: ApprovalsService;
let employeesService: EmployeesService;
let structuresService: SalaryStructuresService;
let salariesService: EmployeeSalariesService;

type User = {
  id: string;
  role: RoleKey;
  scope: TxScope;
  grants: Map<Permission, Scope>;
};

let scopeA: TxScope;
let scopeB: TxScope;
let usersA: {
  founder1: User;
  founder2: User;
  finance1: User;
  finance2: User;
  clerk1: User;
};
let founderB: User;
let financeB: User;
let componentsA: { basic: string; allowance: string; old: string };
let staffAId: string | null = null;

const current: { user: User } = { user: undefined as never };
const rolesByOrg = new Map<string, Partial<Record<RoleKey, string[]>>>();

const grantsOf = (role: RoleKey): Map<Permission, Scope> =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

const salaryGrants = (role: RoleKey): Map<Permission, Scope> => {
  const grants = grantsOf(role);
  grants.set('payroll.salary.read', 'all');
  grants.set('payroll.salary.write', 'all');
  return grants;
};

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
  userIdsWithRole: vi.fn((scope: TxScope, role: RoleKey) =>
    Promise.resolve(rolesByOrg.get(scope.organizationId)?.[role] ?? []),
  ),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const as = (user: User): void => {
  current.user = user;
};

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), (tx) => tx.execute(q));

const errorOf = (body: unknown) => ErrorBodySchema.parse(body).error;

const structureOf = (body: unknown) => SalaryStructureDtoSchema.parse(body);
const salaryOf = (body: unknown) => EmployeeSalaryDtoSchema.parse(body);
const historyOf = (body: unknown) => EmployeeSalaryHistoryDtoSchema.parse(body);

async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

let userSeq = 0;
async function makeUser(
  tenant: { tenantId: string; idpOrgId: string },
  scope: TxScope,
  role: RoleKey,
  grants: Map<Permission, Scope> = grantsOf(role),
): Promise<User> {
  userSeq += 1;
  const { userId } = await createStaffUser(appPool, {
    tenantId: tenant.tenantId,
    organizationId: scope.organizationId,
    idpOrgId: tenant.idpOrgId,
    roleKeys: [role],
  });
  return { id: userId, role, scope, grants };
}

let empSeq = 0;
async function newEmployee(
  scope: TxScope,
  options: { name?: string; employeeNo?: string; preferredName?: string; status?: string } = {},
): Promise<string> {
  empSeq += 1;
  const employeeNo =
    options.employeeNo ?? `E-${String(empSeq).padStart(3, '0')}-${randomUUID().slice(0, 4)}`;
  const result = await exec(
    scope,
    sql`INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, preferred_name, status)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${employeeNo},
                ${options.name ?? 'Rich Moneyworth'}, ${options.preferredName ?? null},
                ${options.status ?? 'active'})
        RETURNING id`,
  );
  return (result.rows[0] as { id: string }).id;
}

async function newComponent(
  scope: TxScope,
  code: string,
  status: 'active' | 'retired' = 'active',
): Promise<string> {
  const result = await exec(
    scope,
    sql`INSERT INTO app.payroll_components
          (tenant_id, organization_id, code, name, kind, calc, status, retired_at)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${code}, ${code}, 'earning', 'fixed',
                ${status}, ${status === 'retired' ? new Date() : null})
        RETURNING id`,
  );
  return (result.rows[0] as { id: string }).id;
}

async function publishSalaryWorkflow(user: User): Promise<void> {
  as(user);
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  await admin.createWorkflow({
    key: DOCUMENT_TYPE,
    name: 'Salary change',
    spec: EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC as WorkflowSpec,
  });
  await publisher.publish(DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
}

let audit: AuditService;

/** A fresh structure in entity A through the real route, with the given components. */
async function makeStructure(
  name: string,
  components: { componentId: string; defaultAmount?: string }[] = [
    { componentId: componentsA.basic },
  ],
  user: User = usersA.finance1,
): Promise<SalaryStructureDto> {
  as(user);
  const res = await request(baseUrl)
    .post('/v1/payroll/structures')
    .set('Idempotency-Key', randomUUID())
    .send({ name, components });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return structureOf(res.body);
}

async function askChange(
  user: User,
  employeeId: string,
  body: {
    effectiveFrom: string;
    structureId: string;
    amounts: { componentId: string; amount: string }[];
    reason: string;
  },
  key: string = randomUUID(),
) {
  as(user);
  return request(baseUrl)
    .put(`/v1/payroll/employees/${employeeId}/salary`)
    .set('Idempotency-Key', key)
    .send(body);
}

async function historyOfEmployee(
  user: User,
  employeeId: string,
): Promise<EmployeeSalaryHistoryDto> {
  as(user);
  const res = await request(baseUrl).get(`/v1/payroll/employees/${employeeId}/salary`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return historyOf(res.body);
}

async function versionOf(requestId: string): Promise<number> {
  const { rows } = await ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  return rows[0]!.version;
}

async function actOn(
  user: User,
  requestId: string,
  action: 'approve' | 'return' | 'reject',
  comment?: string,
): Promise<unknown> {
  const saved = current.user;
  as(user);
  try {
    return await approvals.act(
      requestId,
      {
        action,
        ...(comment === undefined ? {} : { comment }),
        expectedVersion: await versionOf(requestId),
      },
      randomUUID(),
    );
  } finally {
    as(saved);
  }
}

async function approve(user: User, requestId: string): Promise<void> {
  await actOn(user, requestId, 'approve');
}

/** finance1 asks, finance2 and founder1 approve: the salary is active from effectiveFrom. */
async function approvedChange(
  employeeId: string,
  structureId: string,
  effectiveFrom: string,
  amount = AMOUNT,
): Promise<EmployeeSalaryDto> {
  const asked = await askChange(usersA.finance1, employeeId, {
    effectiveFrom,
    structureId,
    amounts: [{ componentId: componentsA.basic, amount }],
    reason: 'Promotion',
  });
  expect(asked.status, JSON.stringify(asked.body)).toBe(202);
  const created = salaryOf(asked.body);
  expect(created.approvalRequestId).not.toBeNull();
  await approve(usersA.finance2, created.approvalRequestId!);
  await approve(usersA.founder1, created.approvalRequestId!);
  return created;
}

async function countRows(table: 'salary_structures' | 'employee_salaries', tenantId: string) {
  const { rows } = await ownerPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM app.${table} WHERE tenant_id = $1`,
    [tenantId],
  );
  return Number(rows[0]!.n);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });
  audit = new AuditService(db);

  const tenantA = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenantA.tenantId, organizationId: tenantA.organizationId };
  const entityB = randomUUID();
  await exec(
    scopeA,
    sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${entityB}, ${scopeA.tenantId}, ${entityB}, ${`E-${entityB}`}, ${`E-${entityB}`},
                ${`E-${entityB}`}, false)`,
  );
  scopeB = { tenantId: scopeA.tenantId, organizationId: entityB };
  const tenantInfo = { tenantId: tenantA.tenantId, idpOrgId: tenantA.idpOrgId };

  usersA = {
    founder1: await makeUser(tenantInfo, scopeA, 'founder'),
    founder2: await makeUser(tenantInfo, scopeA, 'founder'),
    finance1: await makeUser(tenantInfo, scopeA, 'finance', salaryGrants('finance')),
    finance2: await makeUser(tenantInfo, scopeA, 'finance'),
    clerk1: await makeUser(tenantInfo, scopeA, 'sales'),
  };
  founderB = await makeUser(tenantInfo, scopeB, 'founder');
  financeB = await makeUser(tenantInfo, scopeB, 'finance', salaryGrants('finance'));
  rolesByOrg.set(scopeA.organizationId, {
    founder: [usersA.founder1.id, usersA.founder2.id],
    finance: [usersA.finance1.id, usersA.finance2.id],
    sales: [usersA.clerk1.id],
  });
  rolesByOrg.set(scopeB.organizationId, {
    founder: [founderB.id],
    finance: [financeB.id],
  });

  componentsA = {
    basic: await newComponent(scopeA, 'BASIC'),
    allowance: await newComponent(scopeA, 'ALLOWANCE'),
    old: await newComponent(scopeA, 'OLD', 'retired'),
  };

  lockedCheck = new PayrollLockedCheck();
  employeesService = new EmployeesService(
    db,
    caller as never,
    audit,
    new StructureReadService(db, caller as never, new ReportingLineService()),
  );
  const notify = new NotifyService(
    db,
    {} as never,
    directory as never,
    { add: vi.fn() } as never,
  );
  approvals = new ApprovalsService(db, audit, notify, directory as never, caller as never, () => now);
  structuresService = new SalaryStructuresService(db, caller as never, audit, authz as never);
  salariesService = new EmployeeSalariesService(
    db,
    caller as never,
    audit,
    authz as never,
    approvals,
    employeesService,
    lockedCheck,
  );
  approvals.registerSubject(new EmployeeSalaryChangeSubject(salariesService));

  const moduleRef = await Test.createTestingModule({
    controllers: [PayrollSalariesController],
    providers: [
      { provide: DB, useValue: db },
      { provide: PayrollSalariesCaller, useValue: caller },
      { provide: AuthzService, useValue: authz },
      { provide: AuditService, useValue: audit },
      { provide: ApprovalsService, useValue: approvals },
      { provide: EmployeesService, useValue: employeesService },
      { provide: PayrollLockedCheck, useValue: lockedCheck },
      { provide: SalaryStructuresService, useValue: structuresService },
      { provide: EmployeeSalariesService, useValue: salariesService },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;

  await publishSalaryWorkflow(usersA.founder1);
  await publishSalaryWorkflow(founderB);
});

afterAll(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  vi.clearAllMocks();
  current.user = usersA.finance1;
  (lockedCheck as unknown as { checks: unknown[] }).checks = [];
});

function fakeLockedRun(lastDay: string): void {
  (lockedCheck as unknown as { register: (c: (t: unknown, s: unknown, from: string) => Promise<boolean>) => void }).register(
    (_t, _s, fromDate) => Promise.resolve(fromDate <= lastDay),
  );
}

// ------------------------------------------------------------------------------------------------ access

describe('access', () => {
  it('I1 refuses every salary route to a person without payroll.salary.read', async () => {
    as(usersA.clerk1);
    const id = randomUUID();
    const before = {
      structures: await countRows('salary_structures', scopeA.tenantId),
      salaries: await countRows('employee_salaries', scopeA.tenantId),
    };
    const structureBody = { name: 'Blocked Structure', components: [] };
    const updateBody = { name: 'Blocked Structure', components: [], expectedVersion: 1 };
    const changeBody = {
      effectiveFrom: '2026-11-01',
      structureId: id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Blocked',
    };
    const calls = [
      request(baseUrl).get('/v1/payroll/structures'),
      request(baseUrl)
        .post('/v1/payroll/structures')
        .set('Idempotency-Key', randomUUID())
        .send(structureBody),
      request(baseUrl)
        .patch(`/v1/payroll/structures/${id}`)
        .set('Idempotency-Key', randomUUID())
        .send(updateBody),
      request(baseUrl).get('/v1/payroll/employees'),
      request(baseUrl).get(`/v1/payroll/employees/${id}/salary`),
      request(baseUrl)
        .put(`/v1/payroll/employees/${id}/salary`)
        .set('Idempotency-Key', randomUUID())
        .send(changeBody),
    ];
    for (const call of calls) {
      const res = await call;
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(errorOf(res.body).code).toBe('forbidden');
    }
    const writeOnly: User = {
      id: usersA.clerk1.id,
      role: 'sales',
      scope: scopeA,
      grants: new Map([['payroll.salary.write', 'all']]),
    };
    as(writeOnly);
    const writes = [
      request(baseUrl)
        .post('/v1/payroll/structures')
        .set('Idempotency-Key', randomUUID())
        .send(structureBody),
      request(baseUrl)
        .patch(`/v1/payroll/structures/${id}`)
        .set('Idempotency-Key', randomUUID())
        .send(updateBody),
      request(baseUrl)
        .put(`/v1/payroll/employees/${id}/salary`)
        .set('Idempotency-Key', randomUUID())
        .send(changeBody),
    ];
    for (const call of writes) {
      const res = await call;
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(errorOf(res.body).code).toBe('forbidden');
    }
    expect(await countRows('salary_structures', scopeA.tenantId)).toBe(before.structures);
    expect(await countRows('employee_salaries', scopeA.tenantId)).toBe(before.salaries);
  });
});

// ------------------------------------------------------------------------------------------------ structures

describe('structures', () => {
  it('I2 creates a structure and refuses the same name in another case', async () => {
    as(usersA.finance1);
    const res = await request(baseUrl)
      .post('/v1/payroll/structures')
      .set('Idempotency-Key', randomUUID())
      .send({ name: 'Staff A', components: [{ componentId: componentsA.basic, defaultAmount: '20000.00' }] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const created = structureOf(res.body);
    expect(created).toMatchObject({ name: 'Staff A', status: 'active', version: 1 });
    staffAId = created.id;

    const duplicate = await request(baseUrl)
      .post('/v1/payroll/structures')
      .set('Idempotency-Key', randomUUID())
      .send({ name: 'staff a', components: [] });
    expect(duplicate.status, JSON.stringify(duplicate.body)).toBe(409);
    expect(errorOf(duplicate.body).code).toBe('salary_structure_name_taken');

    as(financeB);
    const otherEntity = await request(baseUrl)
      .post('/v1/payroll/structures')
      .set('Idempotency-Key', randomUUID())
      .send({ name: 'Staff A', components: [] });
    expect(otherEntity.status, JSON.stringify(otherEntity.body)).toBe(201);
  });

  it('I3 edits with the current version and refuses a stale one or a retired component', async () => {
    const name = `Grade B ${randomUUID().slice(0, 6)}`;
    const structure = await makeStructure(name);
    as(usersA.finance1);
    const edit = await request(baseUrl)
      .patch(`/v1/payroll/structures/${structure.id}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        expectedVersion: 1,
        name,
        components: [
          { componentId: componentsA.basic, defaultAmount: '21000.00' },
          { componentId: componentsA.allowance },
        ],
      });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(structureOf(edit.body).version).toBe(2);

    const stale = await request(baseUrl)
      .patch(`/v1/payroll/structures/${structure.id}`)
      .set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: 1, name, components: [{ componentId: componentsA.basic }] });
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
    expect(errorOf(stale.body).code).toBe('conflict');

    const retired = await request(baseUrl)
      .patch(`/v1/payroll/structures/${structure.id}`)
      .set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: 2, name, components: [{ componentId: componentsA.old }] });
    expect(retired.status, JSON.stringify(retired.body)).toBe(422);
    const error = errorOf(retired.body);
    expect(error.code).toBe('salary_amounts_invalid');
    expect(error.details?.componentId).toBe(componentsA.old);
  });
});

// ------------------------------------------------------------------------------------------------ change requests

async function salaryCount(employeeId: string): Promise<number> {
  const result = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(
      sql`SELECT count(*)::int AS n FROM app.employee_salaries WHERE employee_id = ${employeeId}`,
    ),
  );
  return Number((result.rows[0] as { n: number }).n);
}

describe('change requests', () => {
  it('I4 refuses a second change while one is waiting', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade I4 ${randomUUID().slice(0, 6)}`);
    const first = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-11-01',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Promotion',
    });
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    expect(salaryOf(first.body)).toMatchObject({
      status: 'pending_approval',
      employeeId,
      effectiveFrom: '2026-11-01',
      effectiveTo: null,
    });
    const second = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-12-01',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Another change',
    });
    expect(second.status, JSON.stringify(second.body)).toBe(409);
    expect(errorOf(second.body).code).toBe('salary_change_pending');
  });

  it('I5 refuses a day a locked run covers', async () => {
    fakeLockedRun('2026-12-31');
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade I5 ${randomUUID().slice(0, 6)}`);
    const res = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-12-15',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Promotion',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    const error = errorOf(res.body);
    expect(error.code).toBe('salary_effective_in_locked_run');
    expect(error.details?.effectiveFrom).toBe('2026-12-15');
    expect(await salaryCount(employeeId)).toBe(0);
  });

  it.each([
    [
      'a component outside the structure',
      (structureId: string) => ({
        effectiveFrom: '2026-11-01',
        structureId,
        amounts: [{ componentId: componentsA.allowance, amount: AMOUNT }],
        reason: 'Promotion',
      }),
    ],
    [
      'a retired component',
      (structureId: string) => ({
        effectiveFrom: '2026-11-01',
        structureId,
        amounts: [{ componentId: componentsA.old, amount: AMOUNT }],
        reason: 'Promotion',
      }),
    ],
    [
      'a duplicate component',
      (structureId: string) => ({
        effectiveFrom: '2026-11-01',
        structureId,
        amounts: [
          { componentId: componentsA.basic, amount: AMOUNT },
          { componentId: componentsA.basic, amount: '100.00' },
        ],
        reason: 'Promotion',
      }),
    ],
    [
      'a negative amount',
      (structureId: string) => ({
        effectiveFrom: '2026-11-01',
        structureId,
        amounts: [{ componentId: componentsA.basic, amount: '-1.00' }],
        reason: 'Promotion',
      }),
    ],
  ])('I6 refuses amounts of %s', async (label, bodyOf) => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade I6 ${label} ${randomUUID().slice(0, 6)}`);
    const res = await askChange(usersA.finance1, employeeId, bodyOf(structure.id));
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(errorOf(res.body).code).toBe('salary_amounts_invalid');
    expect(await salaryCount(employeeId)).toBe(0);
  });

  it('I12 refuses a change nobody else may approve and stores nothing', async () => {
    const tenantC = await createTenantWithEntity(appPool);
    const scopeC: TxScope = {
      tenantId: tenantC.tenantId,
      organizationId: tenantC.organizationId,
    };
    const info = { tenantId: tenantC.tenantId, idpOrgId: tenantC.idpOrgId };
    const founderC = await makeUser(info, scopeC, 'founder');
    const financeC = await makeUser(info, scopeC, 'finance');
    rolesByOrg.set(scopeC.organizationId, {
      founder: [founderC.id],
      finance: [financeC.id],
    });
    const employeeId = await newEmployee(scopeC);
    const basicC = await newComponent(scopeC, 'BASIC');
    await publishSalaryWorkflow(founderC);

    as(founderC);
    const created = await request(baseUrl)
      .post('/v1/payroll/structures')
      .set('Idempotency-Key', randomUUID())
      .send({ name: `C Grade ${randomUUID().slice(0, 6)}`, components: [{ componentId: basicC }] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const structure = structureOf(created.body);
    const body = {
      effectiveFrom: '2026-11-01',
      structureId: structure.id,
      amounts: [{ componentId: basicC, amount: AMOUNT }],
      reason: 'Promotion',
    };
    const key = randomUUID();
    const res = await askChange(founderC, employeeId, body, key);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(errorOf(res.body).code).toBe('NO_ELIGIBLE_APPROVER');
    const { rows: countRowsC } = await ownerPool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.employee_salaries WHERE tenant_id = $1',
      [tenantC.tenantId],
    );
    expect(Number(countRowsC[0]!.n)).toBe(0);

    const again = await askChange(founderC, employeeId, body, key);
    expect(again.status, JSON.stringify(again.body)).toBe(422);
    expect(errorOf(again.body).code).toBe('NO_ELIGIBLE_APPROVER');
    const { rows: afterRows } = await ownerPool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.employee_salaries WHERE tenant_id = $1',
      [tenantC.tenantId],
    );
    expect(Number(afterRows[0]!.n)).toBe(0);
  });

  it('I13 refuses a start day not after the current salary', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade I13 ${randomUUID().slice(0, 6)}`);
    await approvedChange(employeeId, structure.id, '2026-08-01');
    const res = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-08-01',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Backdated',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(errorOf(res.body).message).toBe('The new salary must start after 2026-08-01');
    expect(await salaryCount(employeeId)).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------ approval

describe('approval', () => {
  it('I7 sends the change to Finance, then the Founder, and keeps the requester out', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade I7 ${randomUUID().slice(0, 6)}`);
    const asked = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-11-01',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Promotion',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const salary = salaryOf(asked.body);
    const requestId = salary.approvalRequestId!;
    const { rows: steps } = await ownerPool.query<{ seq: number; role_key: string }>(
      'SELECT seq, role_key FROM app.approval_steps WHERE request_id = $1 ORDER BY seq',
      [requestId],
    );
    expect(steps.map((s) => s.role_key)).toEqual(['finance', 'founder']);

    const refused = await httpErrorOf(actOn(usersA.finance1, requestId, 'approve'));
    expect(refused.getStatus()).toBe(403);
    const history = await historyOfEmployee(usersA.finance1, employeeId);
    expect(history.pending?.status).toBe('pending_approval');
  });

  it('I8 an approved change is active and ends the earlier salary the day it starts', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade I8 ${randomUUID().slice(0, 6)}`);
    const first = await approvedChange(employeeId, structure.id, '2026-08-01');
    const asked = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-11-01',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Promotion',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const second = salaryOf(asked.body);
    await approve(usersA.finance2, second.approvalRequestId!);
    await approve(usersA.founder1, second.approvalRequestId!);

    const history = await historyOfEmployee(usersA.finance1, employeeId);
    expect(history.current).toMatchObject({ id: second.id, status: 'active', effectiveTo: null });
    expect(history.history.find((row) => row.id === first.id)).toMatchObject({
      status: 'superseded',
      effectiveTo: '2026-11-01',
    });
    const { rows } = await ownerPool.query<{ meta: { supersededSalaryId?: string } | null }>(
      'SELECT meta FROM audit.audit_events WHERE tenant_id = $1 AND action = $2 AND entity_id = $3',
      [scopeA.tenantId, 'payroll.salary.changed', second.id],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((row) => row.meta?.supersededSalaryId === first.id)).toBe(true);
  });

  it('I9 a rejected change is rejected and the current salary stays', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade I9 ${randomUUID().slice(0, 6)}`);
    const current0 = await approvedChange(employeeId, structure.id, '2026-08-01');
    const asked = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-11-01',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Promotion',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const second = salaryOf(asked.body);
    await approve(usersA.finance2, second.approvalRequestId!);
    await actOn(usersA.founder1, second.approvalRequestId!, 'reject', 'Not now');

    const history = await historyOfEmployee(usersA.finance1, employeeId);
    expect(history.current).toMatchObject({
      id: current0.id,
      status: 'active',
      effectiveTo: null,
    });
    expect(history.history.find((row) => row.id === second.id)?.status).toBe('rejected');
    const { rows } = await ownerPool.query<{ action: string }>(
      'SELECT action FROM audit.audit_events WHERE tenant_id = $1 AND action = $2 AND entity_id = $3',
      [scopeA.tenantId, 'payroll.salary.change_rejected', second.id],
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it('I10 a returned change is rejected too', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade I10 ${randomUUID().slice(0, 6)}`);
    const asked = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-11-01',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Promotion',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const first = salaryOf(asked.body);
    await actOn(usersA.finance2, first.approvalRequestId!, 'return', 'Please fix the date');
    const history = await historyOfEmployee(usersA.finance1, employeeId);
    expect(history.pending).toBeNull();
    expect(history.history.find((row) => row.id === first.id)?.status).toBe('rejected');

    const again = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-12-01',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Promotion again',
    });
    expect(again.status, JSON.stringify(again.body)).toBe(202);
  });

  it('I11 the salary in force follows the dates', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade I11 ${randomUUID().slice(0, 6)}`);
    const first = await approvedChange(employeeId, structure.id, '2026-08-01');
    const second = await approvedChange(employeeId, structure.id, '2026-11-01');
    const inForce = (day: string) =>
      withTx(db, scopeA, systemActor('test'), (tx) =>
        salariesService.salaryInForce(tx, scopeA, employeeId, day),
      );
    expect((await inForce('2026-10-31'))?.salaryId).toBe(first.id);
    expect((await inForce('2026-11-01'))?.salaryId).toBe(second.id);
    expect(await inForce('2026-07-31')).toBeNull();
  });
});

// -------------------------------------------------------------------------------- no amount leaves the salary tables

describe('no amount leaves the salary tables', () => {
  it('L1 audit rows of a salary change hold no amount', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade L1 ${randomUUID().slice(0, 6)}`);
    const first = await approvedChange(employeeId, structure.id, '2026-08-01');
    const second = await approvedChange(employeeId, structure.id, '2026-11-01');
    const { rows } = await ownerPool.query<{
      before_text: string | null;
      after_text: string | null;
      meta_text: string | null;
    }>(
      `SELECT before::text AS before_text, after::text AS after_text, meta::text AS meta_text
         FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'employee_salaries' AND entity_id = ANY($2::text[])`,
      [scopeA.tenantId, [first.id, second.id]],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.before_text ?? '').not.toContain(AMOUNT);
      expect(row.after_text ?? '').not.toContain(AMOUNT);
      expect(row.meta_text ?? '').not.toContain(AMOUNT);
    }
  });

  it('L2 the approval request holds no amount', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade L2 ${randomUUID().slice(0, 6)}`);
    const asked = await askChange(usersA.finance1, employeeId, {
      effectiveFrom: '2026-11-01',
      structureId: structure.id,
      amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
      reason: 'Promotion',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const salary = salaryOf(asked.body);
    const { rows } = await ownerPool.query<{
      title: string;
      snapshot_text: string;
      facts_text: string;
      snapshot: Record<string, unknown>;
    }>(
      `SELECT title, snapshot::text AS snapshot_text, facts::text AS facts_text, snapshot
         FROM app.approval_requests WHERE id = $1`,
      [salary.approvalRequestId],
    );
    expect(rows).toHaveLength(1);
    const request = rows[0]!;
    expect(request.title).not.toContain(AMOUNT);
    expect(request.snapshot_text).not.toContain(AMOUNT);
    expect(request.facts_text).not.toContain(AMOUNT);
    expect(Object.keys(request.snapshot).sort()).toEqual(
      [
        'employeeId',
        'employeeName',
        'employeeNo',
        'effectiveFrom',
        'structureId',
        'structureName',
        'reason',
      ].sort(),
    );
  });

  it('L3 notifications about the change hold no amount', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade L3 ${randomUUID().slice(0, 6)}`);
    await approvedChange(employeeId, structure.id, '2026-08-01');
    await approvedChange(employeeId, structure.id, '2026-11-01');
    const { rows } = await ownerPool.query<{ title: string; body: string; link: string }>(
      'SELECT title, body, link FROM app.notifications WHERE tenant_id = $1',
      [scopeA.tenantId],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.title).not.toContain(AMOUNT);
      expect(row.body).not.toContain(AMOUNT);
      expect(row.link).not.toContain(AMOUNT);
    }
  });

  it('L4 the idempotency store holds only the id of a salary change', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade L4 ${randomUUID().slice(0, 6)}`);
    const key = randomUUID();
    const asked = await askChange(
      usersA.finance1,
      employeeId,
      {
        effectiveFrom: '2026-11-01',
        structureId: structure.id,
        amounts: [{ componentId: componentsA.basic, amount: AMOUNT }],
        reason: 'Promotion',
      },
      key,
    );
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    const salary = salaryOf(asked.body);
    const { rows } = await ownerPool.query<{ response: unknown }>(
      `SELECT response FROM app.idempotency_keys
        WHERE tenant_id = $1 AND command = 'payroll.salary.change' AND key = $2`,
      [scopeA.tenantId, key],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.response).toEqual({ id: salary.id });
  });

  it('L5 the salary list holds no amount', async () => {
    const employeeId = await newEmployee(scopeA);
    const structure = await makeStructure(`Grade L5 ${randomUUID().slice(0, 6)}`);
    await approvedChange(employeeId, structure.id, '2026-08-01');
    as(usersA.finance1);
    const res = await request(baseUrl).get('/v1/payroll/employees').query({ limit: 100 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(AMOUNT);
    expect(Array.isArray(res.body)).toBe(true);
    const rows = res.body as PayrollEmployeeRowDto[];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      PayrollEmployeeRowDtoSchema.parse(row);
      expect(Object.keys(row).sort()).toEqual(
        [
          'employeeId',
          'employeeName',
          'employeeCode',
          'structureName',
          'effectiveFrom',
          'pendingChange',
        ].sort(),
      );
    }
  });

  it('L6 audit rows of a structure hold the component count, not the default amounts', async () => {
    expect(staffAId).not.toBeNull();
    const { rows } = await ownerPool.query<{ after: unknown }>(
      `SELECT after FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'payroll.structure.saved'
          AND entity_type = 'salary_structures' AND entity_id = $2`,
      [scopeA.tenantId, staffAId!],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ name: 'Staff A', status: 'active', components: 1 });
  });
});
