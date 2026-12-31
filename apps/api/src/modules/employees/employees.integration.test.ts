// Integration test of the employee record on a real Postgres (P7 unit H02, tests E1 to E9): create with no login,
// replay, the field groups each grant reaches, status moves, exit, link and unlink a login, rehire, stale versions,
// the entity scoping and the list filters. Real: migrations, bos_app queries, EmployeesService and AuditService.
// Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/employees.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { EmployeeDtoSchema, ListEmployeesQuerySchema } from '@bos/contracts';
import {
  createDepartment,
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
  employees,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EmployeesService, type EmployeeRow } from './employees.service';
import { ReportingLineService } from './structure/reporting-line.service';
import { StructureReadService } from './structure/structure-read.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scopeA1: TxScope;
let scopeA2: TxScope;
let idpOrgId = '';
let hrUserId = '';

type Grants = Principal['grants'];
const HR: Grants = new Map([
  ['employee.directory.read', 'all'],
  ['employee.read', 'all'],
  ['employee.write', 'all'],
  ['employee.personal.read', 'all'],
  ['employee.personal.write', 'all'],
]);

/** Who calls: an HR user of entity A1 unless a test changes it. */
const current: { scope: TxScope; userId: string; grants: Grants } = {
  scope: { tenantId: '', organizationId: '' },
  userId: '',
  grants: HR,
};
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: {
      userId: current.userId,
      zitadelUserId: 'z-user-1',
      ...current.scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active',
      grants: current.grants,
    } satisfies Principal,
  }),
};

let service: EmployeesService;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  idpOrgId = tenant.idpOrgId;
  scopeA1 = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  scopeA2 = await createEntity(scopeA1.tenantId);
  hrUserId = (await createStaffUser(appPool, { ...scopeA1, idpOrgId })).userId;

  service = new EmployeesService(
    db,
    caller,
    new AuditService(db),
    new StructureReadService(db, caller, new ReportingLineService()),
  );
});

beforeEach(() => {
  current.scope = scopeA1;
  current.userId = hrUserId;
  current.grants = HR;
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

/** A second legal entity of the tenant, as the company-accounts test adds one. */
async function createEntity(tenantId: string): Promise<TxScope> {
  const id = randomUUID();
  await withTx(db, { tenantId, organizationId: id }, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
    );
  });
  return { tenantId, organizationId: id };
}

/** An employee row written straight to the table, in any state. */
async function insertEmployee(
  scope: TxScope,
  values: Partial<typeof employees.$inferInsert> = {},
): Promise<EmployeeRow> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo: `E-${randomUUID().slice(0, 8)}`,
        legalName: 'Seed Person',
        employmentType: 'permanent',
        ...values,
      })
      .returning();
    return row!;
  });
}

/** Status, code and message of a refused call. */
async function refusal(
  run: () => Promise<unknown>,
): Promise<{ status: number; code?: string | undefined; message?: string | undefined }> {
  try {
    await run();
  } catch (error) {
    const e = error as {
      getStatus?: () => number;
      getResponse?: () => string | { code?: string; message?: string };
    };
    if (e.getStatus === undefined) throw error;
    const body = e.getResponse?.();
    return typeof body === 'object'
      ? { status: e.getStatus(), code: body.code, message: body.message }
      : { status: e.getStatus(), message: body };
  }
  throw new Error('expected the call to be refused');
}

/** The service's own audit events of a row (the table trigger's `<table>.insert/update` rows left out). */
async function auditEvents(
  entityId: string,
  prefix: string,
): Promise<{ action: string; meta: Record<string, unknown> | null }[]> {
  const { rows } = await ownerPool.query<{ action: string; meta: Record<string, unknown> | null }>(
    'SELECT action, meta FROM audit.audit_events WHERE entity_id = $1 AND action LIKE $2 ORDER BY id',
    [entityId, `${prefix}.%`],
  );
  return rows;
}

const listQuery = (query: Record<string, unknown> = {}) => ListEmployeesQuerySchema.parse(query);

const minimalBody = (employeeNo: string) => ({
  employeeNo,
  legalName: 'Anita Break',
  employmentType: 'permanent' as const,
});

describe('E1 an employee with no login is created, read and replayed', () => {
  it('creates an onboarding record with no login and replays the same id', async () => {
    const key = randomUUID();
    const first = await service.create(minimalBody('E-0001'), key);
    expect(EmployeeDtoSchema.parse(first)).toEqual(first);
    expect(first.userId).toBeNull();
    expect(first.status).toBe('onboarding');

    const replay = await service.create(minimalBody('E-0001'), key);
    expect(replay.id).toBe(first.id);

    const { rows } = await ownerPool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.employees WHERE organization_id = $1 AND employee_no = $2',
      [scopeA1.organizationId, 'E-0001'],
    );
    expect(rows[0]!.n).toBe(1);
  });
});

describe('E2 a taken employee number answers 409 and is free in another entity', () => {
  it('refuses E-0100 twice in A1 and accepts it in A2', async () => {
    await service.create(minimalBody('E-0100'), randomUUID());
    expect(await refusal(() => service.create(minimalBody('E-0100'), randomUUID()))).toMatchObject({
      status: 409,
      code: 'employee_no_taken',
    });

    current.scope = scopeA2;
    const inA2 = await service.create(minimalBody('E-0100'), randomUUID());
    expect(inA2.employeeNo).toBe('E-0100');
  });
});

describe('E3 each field group is present only with its grant', () => {
  let uRow: EmployeeRow;
  let vRow: EmployeeRow;
  let userU = '';

  beforeAll(async () => {
    userU = (await createStaffUser(appPool, { ...scopeA1, idpOrgId })).userId;
    const userV = (await createStaffUser(appPool, { ...scopeA1, idpOrgId })).userId;
    uRow = await insertEmployee(scopeA1, {
      userId: userU,
      legalName: 'Una Field',
      status: 'active',
      joinDate: '2026-01-05',
      dateOfBirth: '1990-04-01',
    });
    vRow = await insertEmployee(scopeA1, {
      userId: userV,
      legalName: 'Vic Hidden',
      status: 'suspended',
      joinDate: '2026-01-05',
      suspendReason: 'Leave of absence',
    });
  });

  it('(a) a directory reader sees active people with the directory group only', async () => {
    current.grants = new Map([['employee.directory.read', 'all']]);
    const { items } = await service.list(listQuery({ limit: 200 }));
    const u = items.find((item) => item.id === uRow.id);
    expect(u).toBeDefined();
    expect(u).not.toHaveProperty('status');
    expect(u).not.toHaveProperty('employeeNo');
    expect(items.some((item) => item.id === vRow.id)).toBe(false);
    expect((await refusal(() => service.get(vRow.id))).status).toBe(404);
  });

  it('(b) an own reader sees their own record and its personal group, not another one', async () => {
    current.userId = userU;
    current.grants = new Map([
      ['employee.directory.read', 'all'],
      ['employee.read', 'own'],
      ['employee.personal.read', 'own'],
    ]);
    const mine = await service.get(uRow.id);
    expect(mine).toHaveProperty('status', 'active');
    expect(mine).toHaveProperty('dateOfBirth', '1990-04-01');
    expect(mine).not.toHaveProperty('identifiers');
    expect((await refusal(() => service.get(vRow.id))).status).toBe(404);
  });

  it('(c) an identifier reader gets the identifiers key', async () => {
    current.grants = new Map([
      ['employee.directory.read', 'all'],
      ['employee.identifier.read', 'all'],
    ]);
    const dto = await service.get(uRow.id);
    expect(dto).toHaveProperty('identifiers', []);
    expect(dto).not.toHaveProperty('status');
    expect(dto).not.toHaveProperty('dateOfBirth');
  });
});

describe('E4 activate needs a join date; suspend, resume and wrong moves', () => {
  it('moves onboarding to active to suspended and back, and refuses the rest', async () => {
    const created = await service.create(minimalBody('E-0400'), randomUUID());
    expect(
      await refusal(() => service.activate(created.id, { expectedVersion: created.version! })),
    ).toMatchObject({ status: 409, code: 'join_date_required' });

    const dated = await service.update(created.id, {
      expectedVersion: created.version!,
      employee: { joinDate: '2026-12-01' },
    });
    const active = await service.activate(created.id, { expectedVersion: dated.version! });
    expect(active.status).toBe('active');

    expect(
      (await refusal(() => service.suspend(created.id, { expectedVersion: active.version! })))
        .status,
    ).toBe(400);
    const suspended = await service.suspend(created.id, {
      expectedVersion: active.version!,
      reason: 'Under review',
    });
    expect(suspended).toMatchObject({ status: 'suspended', suspendReason: 'Under review' });

    const resumed = await service.resume(created.id, { expectedVersion: suspended.version! });
    expect(resumed).toMatchObject({ status: 'active', suspendReason: null });

    expect(
      await refusal(() => service.resume(created.id, { expectedVersion: resumed.version! })),
    ).toMatchObject({ status: 409, code: 'employee_status_invalid' });
  });
});

describe('E5 an exit dated in the future waits; a past one exits at once; the login is untouched', () => {
  it('keeps U1 active until the date, exits U2, and leaves both logins alone', async () => {
    const u1 = (await createStaffUser(appPool, { ...scopeA1, idpOrgId })).userId;
    const u2 = (await createStaffUser(appPool, { ...scopeA1, idpOrgId })).userId;
    const row1 = await insertEmployee(scopeA1, {
      userId: u1,
      status: 'active',
      joinDate: '2019-01-01',
    });
    const row2 = await insertEmployee(scopeA1, {
      userId: u2,
      status: 'active',
      joinDate: '2019-01-01',
    });

    const later = await service.recordExit(row1.id, {
      expectedVersion: row1.version,
      exitDate: '2099-12-31',
      exitReason: 'Moving abroad',
    });
    expect(later).toMatchObject({ status: 'active', exitDate: '2099-12-31' });

    const past = await service.recordExit(row2.id, {
      expectedVersion: row2.version,
      exitDate: '2020-01-31',
      exitReason: 'Resigned',
    });
    expect(past).toMatchObject({ status: 'exited', exitDate: '2020-01-31' });

    const { rows } = await ownerPool.query<{ status: string }>(
      'SELECT status FROM app.users WHERE id = ANY($1::uuid[]) ORDER BY status',
      [[u1, u2]],
    );
    expect(rows.map((r) => r.status)).toEqual(['active', 'active']);

    const onboarding = await insertEmployee(scopeA1);
    expect(
      await refusal(() =>
        service.recordExit(onboarding.id, {
          expectedVersion: onboarding.version,
          exitDate: '2026-12-01',
          exitReason: 'Never started',
        }),
      ),
    ).toMatchObject({ status: 409, code: 'employee_status_invalid' });
  });
});

describe('E6 a login links to one live record and unlinks', () => {
  it('refuses a portal login and another entity staff, links a staff login once, then unlinks it', async () => {
    const party = await createParty(appPool, { tenantId: scopeA1.tenantId, kind: 'customer' });
    const portal = (
      await createPortalUser(appPool, { tenantId: scopeA1.tenantId, idpOrgId: party.idpOrgId })
    ).userId;
    const otherEntityStaff = (await createStaffUser(appPool, { ...scopeA2, idpOrgId })).userId;
    const staff = (await createStaffUser(appPool, { ...scopeA1, idpOrgId })).userId;
    const record = await insertEmployee(scopeA1);
    const second = await insertEmployee(scopeA1);

    for (const userId of [portal, otherEntityStaff]) {
      expect(
        await refusal(() =>
          service.linkUser(record.id, { expectedVersion: record.version, userId }),
        ),
      ).toMatchObject({ status: 409, code: 'user_not_staff_of_entity' });
    }

    const linked = await service.linkUser(record.id, {
      expectedVersion: record.version,
      userId: staff,
    });
    expect(linked.userId).toBe(staff);
    expect(await auditEvents(record.id, 'employee.user')).toEqual([
      { action: 'employee.user.linked', meta: { userId: staff } },
    ]);

    expect(
      await refusal(() =>
        service.linkUser(second.id, { expectedVersion: second.version, userId: staff }),
      ),
    ).toMatchObject({ status: 409, code: 'user_already_linked' });

    const unlinked = await service.unlinkUser(record.id, linked.version!);
    expect(unlinked.userId).toBeNull();
    expect((await auditEvents(record.id, 'employee.user')).map((e) => e.action)).toEqual([
      'employee.user.linked',
      'employee.user.unlinked',
    ]);
  });
});

describe('E7 a rehire creates a new record with the same login and keeps the old one', () => {
  it('creates an onboarding successor linked to the login, once', async () => {
    const user = (await createStaffUser(appPool, { ...scopeA1, idpOrgId })).userId;
    const old = await insertEmployee(scopeA1, {
      userId: user,
      legalName: 'Ray Hire',
      status: 'exited',
      joinDate: '2020-01-01',
      exitDate: '2025-06-30',
      exitReason: 'Resigned',
    });
    const body = {
      employeeNo: 'E-0200',
      joinDate: '2026-12-01',
      employmentType: 'permanent' as const,
      linkUser: true,
    };

    const rehired = await service.rehire(old.id, body, randomUUID());
    expect(rehired).toMatchObject({
      status: 'onboarding',
      previousEmployeeId: old.id,
      userId: user,
      legalName: 'Ray Hire',
      employeeNo: 'E-0200',
    });
    expect(rehired.id).not.toBe(old.id);

    const { rows } = await ownerPool.query<{ version: number; status: string }>(
      'SELECT version, status FROM app.employees WHERE id = $1',
      [old.id],
    );
    expect(rows[0]).toEqual({ version: old.version, status: 'exited' });
    expect((await auditEvents(rehired.id, 'employee')).map((e) => e.action)).toContain(
      'employee.rehired',
    );

    expect(
      await refusal(() => service.rehire(old.id, { ...body, employeeNo: 'E-0201' }, randomUUID())),
    ).toMatchObject({ status: 409, code: 'employee_status_invalid' });
  });
});

describe('E8 a stale version answers 409 and another entity row is 404', () => {
  it('refuses version 1 of a row at version 2, and hides an A2 row from A1', async () => {
    const row = await insertEmployee(scopeA1, { version: 2 });
    expect(
      await refusal(() =>
        service.update(row.id, { expectedVersion: 1, employee: { legalName: 'Too Late' } }),
      ),
    ).toEqual({
      status: 409,
      message: 'This record was changed by someone else; reload it and try again',
    });

    const elsewhere = await insertEmployee(scopeA2);
    expect(await refusal(() => service.get(elsewhere.id))).toMatchObject({
      status: 404,
      code: 'not_found',
    });
  });
});

describe('E9 the list searches, filters and counts', () => {
  it('answers each filter with the expected rows', async () => {
    const scope = await createEntity(scopeA1.tenantId);
    current.scope = scope;
    const { departmentId } = await createDepartment(appPool, { ...scope, name: 'Finance' });
    const deptUser = (await createStaffUser(appPool, { ...scope, idpOrgId, departmentId })).userId;

    const anita = await insertEmployee(scope, {
      legalName: 'Anita Break',
      status: 'active',
      joinDate: '2026-01-01',
      recordComplete: true,
    });
    const doug = await insertEmployee(scope, {
      legalName: 'Doug Gate',
      status: 'active',
      joinDate: '2026-01-01',
      recordComplete: true,
      userId: deptUser,
    });
    const penny = await insertEmployee(scope, { legalName: 'Penny Pincher' });
    const rich = await insertEmployee(scope, {
      legalName: 'Rich Moneyworth',
      status: 'active',
      joinDate: '2026-01-01',
    });
    const tim = await insertEmployee(scope, {
      legalName: 'Tim Sheet',
      status: 'suspended',
      joinDate: '2026-01-01',
      suspendReason: 'Review',
      recordComplete: true,
    });

    const ids = async (query: Record<string, unknown>) =>
      (await service.list(listQuery(query))).items.map((item) => item.id);

    expect(await ids({ q: 'brea' })).toEqual([anita.id]);
    expect(await ids({ status: ['suspended'] })).toEqual([tim.id]);
    expect(await ids({ incomplete: 'true' })).toEqual([penny.id, rich.id]);

    const byDept = await service.list(listQuery({ departmentId }));
    expect(byDept.items.map((item) => item.id)).toEqual([doug.id]);
    expect(byDept.items[0]).toMatchObject({ departmentId, departmentName: 'Finance' });

    expect(await service.list(listQuery({ positionId: randomUUID() }))).toEqual({
      items: [],
      total: 0,
    });

    const page = await service.list(listQuery({ limit: 2 }));
    expect(page.total).toBe(5);
    expect(page.items.map((item) => item.id)).toEqual([anita.id, doug.id]);
  });
});

describe('E10 the directory filters never match a field the caller cannot see', () => {
  it('finds by name only, until the caller reads every record', async () => {
    const scope = await createEntity(scopeA1.tenantId);
    current.scope = scope;
    const lena = await insertEmployee(scope, {
      employeeNo: 'E10-SECRET-0001',
      legalName: 'Lena Ledger',
      status: 'active',
      joinDate: '2026-01-01',
    });
    await insertEmployee(scope, {
      employeeNo: 'E10-SECRET-0002',
      legalName: 'Otto Overtime',
      status: 'active',
      joinDate: '2026-01-01',
    });

    current.grants = new Map([['employee.directory.read', 'all']]);
    expect(await service.list(listQuery({ q: 'E10-SECRET-0001' }))).toEqual({
      items: [],
      total: 0,
    });
    expect(await service.list(listQuery({ incomplete: 'true' }))).toEqual({ items: [], total: 0 });
    const byName = await service.list(listQuery({ q: 'Lena Ledger' }));
    expect(byName.items.map((item) => item.id)).toEqual([lena.id]);
    expect(byName.total).toBe(1);

    current.grants = new Map([
      ['employee.directory.read', 'all'],
      ['employee.read', 'all'],
    ]);
    const byNumber = await service.list(listQuery({ q: 'E10-SECRET-0001' }));
    expect(byNumber.items.map((item) => item.id)).toEqual([lena.id]);
    expect(byNumber.total).toBe(1);
  });
});

describe('E12 employee numbering pattern', () => {
  it('continues after existing numbers with no counter row, auto-issues a blank number and advances on a manual one', async () => {
    const scope = await createEntity(scopeA1.tenantId);
    current.scope = scope;
    current.grants = HR;
    for (let i = 1; i <= 5; i += 1) {
      await insertEmployee(scope, {
        employeeNo: `E-000${i}`,
        legalName: `Existing ${i}`,
      });
    }

    expect(await service.nextNumber()).toEqual({
      employeeNo: 'E-0006',
      pattern: 'E-{SEQ:4}',
    });

    const auto = await service.create(
      { legalName: 'Auto Number', employmentType: 'permanent' },
      randomUUID(),
    );
    expect(auto.employeeNo).toBe('E-0006');
    expect(await service.nextNumber()).toEqual({
      employeeNo: 'E-0007',
      pattern: 'E-{SEQ:4}',
    });

    const manual = await service.create(minimalBody('E-0010'), randomUUID());
    expect(manual.employeeNo).toBe('E-0010');
    expect(await service.nextNumber()).toEqual({
      employeeNo: 'E-0011',
      pattern: 'E-{SEQ:4}',
    });
  });
});

describe('E11 a replay answers with the field groups of the grants held at replay time', () => {
  const withoutPersonal = (): Grants =>
    new Map([...HR].filter(([permission]) => permission !== 'employee.personal.read'));

  it('a create replayed after the personal grant is removed has no personal group', async () => {
    const key = randomUUID();
    const first = await service.create(minimalBody('E-1100'), key);
    expect(first).toHaveProperty('dateOfBirth');

    current.grants = withoutPersonal();
    const replay = await service.create(minimalBody('E-1100'), key);
    expect(replay.id).toBe(first.id);
    expect(replay).not.toHaveProperty('dateOfBirth');
  });

  it('a rehire replayed after the personal grant is removed has no personal group', async () => {
    const old = await insertEmployee(scopeA1, {
      legalName: 'Ray Replay',
      status: 'exited',
      joinDate: '2020-01-01',
      exitDate: '2025-06-30',
      exitReason: 'Resigned',
    });
    const body = {
      employeeNo: 'E-1101',
      joinDate: '2026-12-01',
      employmentType: 'permanent' as const,
      linkUser: false,
    };
    const key = randomUUID();
    const first = await service.rehire(old.id, body, key);
    expect(first).toHaveProperty('dateOfBirth');

    current.grants = withoutPersonal();
    const replay = await service.rehire(old.id, body, key);
    expect(replay.id).toBe(first.id);
    expect(replay).not.toHaveProperty('dateOfBirth');
  });
});
