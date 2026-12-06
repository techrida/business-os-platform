// Integration test of employee identity numbers on a real Postgres (P7 unit H02, tests I1 to I4): sealed with the
// field cipher and the row id as AAD, shown as their last four, revealed with one audit event, only as far as the
// grant reaches, and never opened from another row. Real: migrations, bos_app queries, the services, AuditService
// and FieldCipher (a test keyring). Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/employee-identifiers.integration.test.ts
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity, employeeIdentifiers, employees } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { FieldKeyring } from '../../platform/config/config';
import { FieldCipher, FieldCipherError } from '../../platform/crypto/field-cipher';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EmployeeIdentifiersService } from './employee-identifiers.service';
import { EmployeesService, type EmployeeRow } from './employees.service';
import { ReportingLineService } from './structure/reporting-line.service';
import { StructureReadService } from './structure/structure-read.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
let idpOrgId = '';
let hrUserId = '';

type Grants = Principal['grants'];
const HR: Grants = new Map([
  ['employee.directory.read', 'all'],
  ['employee.write', 'all'],
  ['employee.identifier.read', 'all'],
]);

/** Who calls: an HR user of the entity unless a test changes it. */
const current: { userId: string; grants: Grants } = { userId: '', grants: HR };
const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: {
      userId: current.userId,
      zitadelUserId: 'z-user-1',
      ...scope,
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

const cipher = new FieldCipher(new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]])));
let employeesService: EmployeesService;
let service: EmployeeIdentifiersService;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  idpOrgId = tenant.idpOrgId;
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  hrUserId = (await createStaffUser(appPool, { ...scope, idpOrgId })).userId;

  const audit = new AuditService(db);
  employeesService = new EmployeesService(
    db,
    caller,
    audit,
    new StructureReadService(db, caller, new ReportingLineService()),
  );
  service = new EmployeeIdentifiersService(db, caller, cipher, audit, employeesService);
});

beforeEach(() => {
  current.userId = hrUserId;
  current.grants = HR;
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

/** An active employee row written straight to the table. */
async function insertEmployee(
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
        status: 'active',
        joinDate: '2026-01-05',
        ...values,
      })
      .returning();
    return row!;
  });
}

/** The stored identifier row of (employee, kind), read as owner. */
async function storedIdentifier(
  employeeId: string,
  kind: string,
): Promise<{ id: string; value_enc: Buffer }> {
  const { rows } = await ownerPool.query<{ id: string; value_enc: Buffer }>(
    'SELECT id, value_enc FROM app.employee_identifiers WHERE employee_id = $1 AND kind = $2',
    [employeeId, kind],
  );
  return rows[0]!;
}

describe('I1 an identity number is stored sealed and shown as its last four', () => {
  it('seals the value with the row id and lists only the last four', async () => {
    const employee = await insertEmployee();
    const dto = await service.set(employee.id, 'pan', { value: '123456789' });
    expect(dto).toMatchObject({ kind: 'pan', last4: '6789', purged: false });

    const stored = await storedIdentifier(employee.id, 'pan');
    expect(stored.value_enc.toString('utf8')).not.toContain('123456789');
    expect(cipher.decrypt(stored.value_enc, `employee_identifiers:${stored.id}`)).toBe('123456789');

    const read = await employeesService.get(employee.id);
    expect(read.identifiers).toHaveLength(1);
    expect(read.identifiers?.[0]).toMatchObject({ kind: 'pan', last4: '6789', purged: false });
  });
});

describe('I2 revealing a number returns it and writes one audit event', () => {
  it('returns the value and records employee.identifier.revealed once', async () => {
    const employee = await insertEmployee();
    await service.set(employee.id, 'pan', { value: '123456789' });
    const stored = await storedIdentifier(employee.id, 'pan');

    expect(await service.reveal(employee.id, 'pan')).toEqual({ value: '123456789' });

    const { rows } = await ownerPool.query<{ entity_type: string; meta: unknown }>(
      `SELECT entity_type, meta FROM audit.audit_events
        WHERE entity_id = $1 AND action = 'employee.identifier.revealed'`,
      [stored.id],
    );
    expect(rows).toEqual([{ entity_type: 'employee_identifiers', meta: { kind: 'pan' } }]);
  });
});

describe('I3 the reveal reaches only what the grant reaches', () => {
  it('reveals the caller own number and answers 404 for another person', async () => {
    const userU = (await createStaffUser(appPool, { ...scope, idpOrgId })).userId;
    const userV = (await createStaffUser(appPool, { ...scope, idpOrgId })).userId;
    const own = await insertEmployee({ userId: userU });
    const other = await insertEmployee({ userId: userV });
    await service.set(own.id, 'pan', { value: '111122223' });
    await service.set(other.id, 'pan', { value: '444455556' });

    current.userId = userU;
    current.grants = new Map([['employee.identifier.read', 'own']]);
    expect(await service.reveal(own.id, 'pan')).toEqual({ value: '111122223' });
    await expect(service.reveal(other.id, 'pan')).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found' },
    });
  });
});

describe('I4 a sealed value copied to another row does not open', () => {
  it('refuses to open row 1 ciphertext under row 2 id', async () => {
    const first = await insertEmployee();
    const second = await insertEmployee();
    await service.set(first.id, 'pan', { value: '123456789' });
    await service.set(second.id, 'pan', { value: '987654321' });
    const copied = await storedIdentifier(first.id, 'pan');

    await withTx(db, scope, systemActor('test'), async (tx) => {
      await tx
        .update(employeeIdentifiers)
        .set({ valueEnc: copied.value_enc })
        .where(
          and(
            eq(employeeIdentifiers.tenantId, scope.tenantId),
            eq(employeeIdentifiers.organizationId, scope.organizationId),
            eq(employeeIdentifiers.employeeId, second.id),
          ),
        );
    });

    await expect(service.reveal(second.id, 'pan')).rejects.toBeInstanceOf(FieldCipherError);
  });
});
