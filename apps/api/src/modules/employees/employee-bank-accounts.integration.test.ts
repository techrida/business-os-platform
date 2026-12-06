// Integration test of employee bank accounts on a real Postgres (P7 unit H02, tests K1 to K6): the number sealed
// with the row id as AAD and shown as its last four, one active primary per employee (the first account is primary;
// a later one only when HR says so, lead ruling R-74), retire and set-primary, the audited reveal, the payout lookup
// and the idempotent create that stores no number. Real: migrations, bos_app queries, the services, AuditService and
// FieldCipher (a test keyring). Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/employee-bank-accounts.integration.test.ts
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import type { EmployeeBankAccountDto } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, employees } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { FieldKeyring } from '../../platform/config/config';
import { FieldCipher } from '../../platform/crypto/field-cipher';
import type { Db } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EmployeeBankAccountsService } from './employee-bank-accounts.service';
import { EmployeesService, type EmployeeRow } from './employees.service';
import { ReportingLineService } from './structure/reporting-line.service';
import { StructureReadService } from './structure/structure-read.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
let hrUserId = '';

const HR: Principal['grants'] = new Map([
  ['employee.directory.read', 'all'],
  ['employee.bank.read', 'all'],
  ['employee.bank.write', 'all'],
]);

const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: hrUserId, correlationId: 'test-corr' },
    principal: {
      userId: hrUserId,
      zitadelUserId: 'z-user-1',
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active',
      grants: HR,
    } satisfies Principal,
  }),
};

const cipher = new FieldCipher(new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]])));
let service: EmployeeBankAccountsService;

const NUMBER = '001234567890';

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  hrUserId = (await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId })).userId;

  const audit = new AuditService(db);
  service = new EmployeeBankAccountsService(
    db,
    caller,
    cipher,
    audit,
    new EmployeesService(
      db,
      caller,
      audit,
      new StructureReadService(db, caller, new ReportingLineService()),
    ),
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

/** An active employee row written straight to the table. */
async function insertEmployee(): Promise<EmployeeRow> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo: `E-${randomUUID().slice(0, 8)}`,
        legalName: 'Anita Break',
        employmentType: 'permanent',
        status: 'active',
        joinDate: '2026-01-05',
      })
      .returning();
    return row!;
  });
}

/** A new account for the employee, with a fresh Idempotency-Key. */
function addAccount(
  employeeId: string,
  isPrimary: boolean,
  accountNumber = '0012 3456 7890',
): Promise<EmployeeBankAccountDto> {
  return service.create(
    employeeId,
    {
      bankName: 'Nabil Bank',
      branch: 'Thamel',
      accountName: 'Anita Break',
      accountNumber,
      isPrimary,
    },
    randomUUID(),
  );
}

/** The active primary accounts of an employee, as listed. */
async function activePrimaries(employeeId: string): Promise<string[]> {
  return (await service.list(employeeId))
    .filter((account) => account.isPrimary && account.status === 'active')
    .map((account) => account.id);
}

const primaryOf = (employeeId: string) =>
  withTx(
    db,
    scope,
    systemActor('test'),
    async (tx) => await service.primaryAccountFor(tx, scope, employeeId),
    READ_ONLY,
  );

describe('K1 the first account is sealed, shown as last four and made primary', () => {
  it('makes the first account primary even when isPrimary is false, and stores no open number', async () => {
    const employee = await insertEmployee();
    const account = await addAccount(employee.id, false);
    expect(account).toMatchObject({ last4: '7890', isPrimary: true, status: 'active' });

    const { rows } = await ownerPool.query<{ account_number_enc: Buffer }>(
      'SELECT account_number_enc FROM app.employee_bank_accounts WHERE id = $1',
      [account.id],
    );
    expect(rows[0]!.account_number_enc.toString('utf8')).not.toContain(NUMBER);
  });
});

describe('K2 a new primary account takes the flag from the old one', () => {
  it('leaves exactly one active primary, the new one', async () => {
    const employee = await insertEmployee();
    const first = await addAccount(employee.id, false);
    const second = await addAccount(employee.id, true, '9988 7766 5544');
    expect(second.isPrimary).toBe(true);
    expect(await activePrimaries(employee.id)).toEqual([second.id]);
    expect((await service.list(employee.id)).find((a) => a.id === first.id)?.isPrimary).toBe(false);
  });
});

describe('K3 retire clears the flag; a retired account cannot become primary', () => {
  it('retires the primary and refuses to make it primary again', async () => {
    const employee = await insertEmployee();
    const primary = await addAccount(employee.id, true);
    await addAccount(employee.id, false, '9988 7766 5544');

    const retired = await service.retire(employee.id, primary.id, primary.version);
    expect(retired).toMatchObject({ status: 'retired', isPrimary: false });

    await expect(
      service.setPrimary(employee.id, primary.id, retired.version),
    ).rejects.toMatchObject({ status: 409, response: { code: 'conflict' } });
  });

  it('after the primary is retired, a new secondary account stays secondary (R-74)', async () => {
    const employee = await insertEmployee();
    const a = await addAccount(employee.id, true);
    const b = await addAccount(employee.id, false, '9988 7766 5544');
    expect(b.isPrimary).toBe(false);
    await service.retire(employee.id, a.id, a.version);

    const c = await addAccount(employee.id, false, '1122 3344 5566');
    expect(c.isPrimary).toBe(false);
    expect(await primaryOf(employee.id)).toBeNull();
  });
});

describe('K4 revealing an account number is audited', () => {
  it('returns the open number and records employee.bank.revealed', async () => {
    const employee = await insertEmployee();
    const account = await addAccount(employee.id, true);
    expect(await service.reveal(employee.id, account.id)).toEqual({ value: NUMBER });

    const { rows } = await ownerPool.query<{ entity_type: string }>(
      `SELECT entity_type FROM audit.audit_events
        WHERE entity_id = $1 AND action = 'employee.bank.revealed'`,
      [account.id],
    );
    expect(rows).toEqual([{ entity_type: 'employee_bank_accounts' }]);
  });
});

describe('K5 primaryAccountFor gives the open number of the active primary or null', () => {
  it('opens the new primary and answers null for an employee with no account', async () => {
    const employee = await insertEmployee();
    await addAccount(employee.id, false);
    const second = await addAccount(employee.id, true, '9988 7766 5544');

    expect(await primaryOf(employee.id)).toEqual({
      bankAccountId: second.id,
      bankName: 'Nabil Bank',
      branch: 'Thamel',
      accountName: 'Anita Break',
      accountNumber: '998877665544',
      last4: '5544',
    });

    const without = await insertEmployee();
    expect(await primaryOf(without.id)).toBeNull();
  });
});

describe('K6 a retried create returns the same account and stores no number in the key row', () => {
  it('replays the first answer and keeps the number out of app.idempotency_keys', async () => {
    const employee = await insertEmployee();
    const key = randomUUID();
    const body = {
      bankName: 'Nabil Bank',
      accountName: 'Anita Break',
      accountNumber: '0012 3456 7890',
      isPrimary: true,
    };
    const first = await service.create(employee.id, body, key);
    const replay = await service.create(employee.id, body, key);
    expect(replay.id).toBe(first.id);

    const { rows: accounts } = await ownerPool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.employee_bank_accounts WHERE employee_id = $1',
      [employee.id],
    );
    expect(accounts[0]!.n).toBe(1);

    const { rows } = await ownerPool.query<{ response: string; request_hash: string }>(
      `SELECT response::text AS response, encode(request_hash, 'escape') AS request_hash
         FROM app.idempotency_keys WHERE key = $1`,
      [key],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.response).not.toContain(NUMBER);
    expect(rows[0]!.request_hash).not.toContain(NUMBER);
  });
});

describe('K7 set-primary moves the flag, and a stale version moves nothing', () => {
  it('makes a secondary account primary, then refuses the old primary at its stale version', async () => {
    const employee = await insertEmployee();
    const first = await addAccount(employee.id, true);
    const second = await addAccount(employee.id, false, '9988 7766 5544');
    expect(await activePrimaries(employee.id)).toEqual([first.id]);

    const promoted = await service.setPrimary(employee.id, second.id, second.version);
    expect(promoted.isPrimary).toBe(true);
    expect(await activePrimaries(employee.id)).toEqual([second.id]);

    // Clearing the flag moved the first account past the version read above.
    await expect(service.setPrimary(employee.id, first.id, first.version)).rejects.toMatchObject({
      status: 409,
    });
    expect(await activePrimaries(employee.id)).toEqual([second.id]);
  });
});
