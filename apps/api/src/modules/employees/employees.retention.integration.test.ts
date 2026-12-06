// Integration test of the employee-file retention handler on a real Postgres (P7 unit H05, tests G1 to G4): the
// personal columns, identifier numbers and bank account numbers of a person who left before the cut-off are purged;
// people still employed or who left after the cut-off keep every value; name, number and dates stay; a second purge
// changes nothing. Real: migrations, bos_app queries (no-RLS test role), the handler.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/employees.retention.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  createStaffUser,
  createTenantWithEntity,
  employeeBankAccounts,
  employeeIdentifiers,
  employees,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { EmployeeFileRetentionHandler } from './employees.retention';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const CUT_OFF = '2026-06-05';

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
const handler = new EmployeeFileRetentionHandler();

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

interface World {
  scope: TxScope;
  userId: string;
}

async function newWorld(): Promise<World> {
  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId });
  return { scope, userId };
}

const inTx = <T>(w: World, fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(db, w.scope, systemActor('people.retention'), async (tx) => await fn(tx));

const purge = (w: World): Promise<number> => inTx(w, (tx) => handler.purge(tx, w.scope, CUT_OFF));

/** An employee with every personal column filled, one identifier and one bank account; returns its id. */
async function insertPerson(
  w: World,
  values: Partial<typeof employees.$inferInsert> = {},
): Promise<string> {
  return inTx(w, async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: w.scope.tenantId,
        organizationId: w.scope.organizationId,
        employeeNo: `E-${randomUUID().slice(0, 8)}`,
        legalName: 'Anita Break',
        employmentType: 'permanent',
        status: 'active',
        joinDate: '2024-01-05',
        gender: 'female',
        dateOfBirth: '1990-04-02',
        personalEmail: 'anita@example.com',
        personalPhone: '+9779800000000',
        currentAddress: { line1: 'Lazimpat' },
        permanentAddress: { line1: 'Pokhara' },
        emergencyContact: { name: 'Ram', phone: '+9779811111111' },
        ...values,
      })
      .returning({ id: employees.id });
    const employeeId = row!.id;
    await tx.insert(employeeIdentifiers).values({
      tenantId: w.scope.tenantId,
      organizationId: w.scope.organizationId,
      employeeId,
      kind: 'pan',
      valueEnc: Buffer.from('dummy-cipher-bytes'),
      last4: '6789',
      updatedBy: w.userId,
    });
    await tx.insert(employeeBankAccounts).values({
      tenantId: w.scope.tenantId,
      organizationId: w.scope.organizationId,
      employeeId,
      bankName: 'Everest Bank',
      accountName: 'Anita Break',
      accountNumberEnc: Buffer.from('dummy-cipher-bytes'),
      last4: '4321',
      isPrimary: true,
      createdBy: w.userId,
    });
    return employeeId;
  });
}

const exited = (exitDate: string): Partial<typeof employees.$inferInsert> => ({
  status: 'exited',
  exitDate,
  exitReason: 'resigned',
});

interface PersonRow {
  legal_name: string;
  employee_no: string;
  join_date: string;
  exit_date: string | null;
  status: string;
  gender: string | null;
  date_of_birth: string | null;
  personal_email: string | null;
  personal_phone: string | null;
  current_address: unknown;
  permanent_address: unknown;
  emergency_contact: unknown;
  personal_purged_at: Date | null;
  version: number;
}

async function person(id: string): Promise<PersonRow> {
  const { rows } = await ownerPool.query<PersonRow>(
    `SELECT legal_name, employee_no, to_char(join_date, 'YYYY-MM-DD') AS join_date,
            to_char(exit_date, 'YYYY-MM-DD') AS exit_date, status, gender,
            to_char(date_of_birth, 'YYYY-MM-DD') AS date_of_birth, personal_email, personal_phone,
            current_address, permanent_address, emergency_contact, personal_purged_at, version
       FROM app.employees WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

interface SecretRow {
  enc: Buffer | null;
  last4: string | null;
  purged_at: Date | null;
}

async function identifier(employeeId: string): Promise<SecretRow> {
  const { rows } = await ownerPool.query<SecretRow>(
    'SELECT value_enc AS enc, last4, purged_at FROM app.employee_identifiers WHERE employee_id = $1',
    [employeeId],
  );
  return rows[0]!;
}

async function bank(employeeId: string): Promise<SecretRow> {
  const { rows } = await ownerPool.query<SecretRow>(
    'SELECT account_number_enc AS enc, last4, purged_at FROM app.employee_bank_accounts WHERE employee_id = $1',
    [employeeId],
  );
  return rows[0]!;
}

describe('employee file purge after exit', () => {
  it('G1 purges the personal data, identifiers and bank numbers of a person who left before the cut-off', async () => {
    const w = await newWorld();
    const id = await insertPerson(w, exited('2026-01-10'));
    expect(await purge(w)).toBe(3);
    const p = await person(id);
    expect(p).toMatchObject({
      gender: null,
      date_of_birth: null,
      personal_email: null,
      personal_phone: null,
      current_address: null,
      permanent_address: null,
      emergency_contact: null,
    });
    expect(p.personal_purged_at).not.toBeNull();
    for (const secret of [await identifier(id), await bank(id)]) {
      expect(secret.enc).toBeNull();
      expect(secret.last4).toBeNull();
      expect(secret.purged_at).not.toBeNull();
    }
  });

  it('G2 keeps everything of a person still employed and of one who left after the cut-off', async () => {
    const w = await newWorld();
    const employed = await insertPerson(w);
    const leftLater = await insertPerson(w, exited('2026-07-01'));
    const before = [await person(employed), await person(leftLater)];
    expect(await purge(w)).toBe(0);
    expect([await person(employed), await person(leftLater)]).toEqual(before);
    for (const id of [employed, leftLater]) {
      expect((await identifier(id)).enc).not.toBeNull();
      expect((await bank(id)).last4).toBe('4321');
    }
  });

  it('G3 keeps name, number and dates', async () => {
    const w = await newWorld();
    const id = await insertPerson(w, exited('2026-01-10'));
    const before = await person(id);
    await purge(w);
    const after = await person(id);
    expect({
      legal_name: after.legal_name,
      employee_no: after.employee_no,
      join_date: after.join_date,
      exit_date: after.exit_date,
      status: after.status,
    }).toEqual({
      legal_name: before.legal_name,
      employee_no: before.employee_no,
      join_date: '2024-01-05',
      exit_date: '2026-01-10',
      status: 'exited',
    });
  });

  it('G4 a second purge changes nothing', async () => {
    const w = await newWorld();
    const id = await insertPerson(w, exited('2026-01-10'));
    expect(await purge(w)).toBe(3);
    const version = (await person(id)).version;
    expect(await purge(w)).toBe(0);
    expect((await person(id)).version).toBe(version);
  });

  it('G5 a value written after a purge is purged by the next run', async () => {
    const w = await newWorld();
    const id = await insertPerson(w, exited('2026-01-10'));
    expect(await purge(w)).toBe(3);
    await inTx(w, async (tx) => {
      await tx
        .update(employeeIdentifiers)
        .set({ valueEnc: Buffer.from('new-cipher-bytes'), last4: '1111', purgedAt: null })
        .where(eq(employeeIdentifiers.employeeId, id));
      await tx
        .update(employees)
        .set({ personalEmail: 'again@example.com' })
        .where(eq(employees.id, id));
    });
    expect(await purge(w)).toBe(2);
    expect((await person(id)).personal_email).toBeNull();
    expect(await identifier(id)).toMatchObject({ enc: null, last4: null });
    expect(await purge(w)).toBe(0);
  });
});
