// Integration test of what the audit trail keeps of employee writes (P7 unit H02, tests A1 and A2): no audit row holds
// a personal, identity or account value, and an audit-only reader gets none of an employee's values back. Real:
// migrations, bos_app queries, the three services, AuditService and its list, the cost and People read filters,
// FieldCipher (a test keyring). Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/employees.audit.integration.test.ts
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { eventsVisibleTo } from '../../platform/audit/cost-redaction';
import { AuditService } from '../../platform/audit/audit.service';
import { peopleEventsVisibleTo } from '../../platform/audit/people-redaction';
import type { Principal } from '../../platform/authz/principal';
import { FieldKeyring } from '../../platform/config/config';
import { FieldCipher } from '../../platform/crypto/field-cipher';
import type { Db } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { EmployeeBankAccountsService } from './employee-bank-accounts.service';
import { EmployeeIdentifiersService } from './employee-identifiers.service';
import { EmployeesService } from './employees.service';
import { ReportingLineService } from './structure/reporting-line.service';
import { StructureReadService } from './structure/structure-read.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
let audit: AuditService;
let employees: EmployeesService;
let identifiers: EmployeeIdentifiersService;
let bank: EmployeeBankAccountsService;
let actingUserId = '';

const HR: Principal['grants'] = new Map([
  ['employee.directory.read', 'all'],
  ['employee.read', 'all'],
  ['employee.write', 'all'],
  ['employee.personal.read', 'all'],
  ['employee.personal.write', 'all'],
  ['employee.identifier.read', 'all'],
  ['employee.bank.read', 'all'],
  ['employee.bank.write', 'all'],
]);

const principalWith = (grants: Principal['grants']): Principal => ({
  userId: actingUserId,
  zitadelUserId: 'z-user-1',
  ...scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status: 'active',
  grants,
});

const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: actingUserId, correlationId: 'test-corr' },
    principal: principalWith(HR),
  }),
};

const cipher = new FieldCipher(new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]])));

/** The values typed in A1; none may reach an audit row. */
const TYPED = {
  dateOfBirth: '1991-04-17',
  personalEmail: 'anita.private@example.test',
  personalPhone: '+977-9841-555123',
  addressLine: '17 Jhamsikhel Marg',
  identityNumber: '602117834',
  accountNumber: '0098765432101',
};

/** The ids A1 wrote: the employee, its identifier row and its bank account. */
const written = { employeeId: '', identifierId: '', accountId: '' };

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  actingUserId = (await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId })).userId;
  audit = new AuditService(db);
  employees = new EmployeesService(
    db,
    caller,
    audit,
    new StructureReadService(db, caller, new ReportingLineService()),
  );
  identifiers = new EmployeeIdentifiersService(db, caller, cipher, audit, employees);
  bank = new EmployeeBankAccountsService(db, caller, cipher, audit, employees);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('the audit trail of employee writes', () => {
  it("A1 no audit row of this unit's writes holds a personal, identity or account value", async () => {
    const created = await employees.create(
      { employeeNo: 'E-0001', legalName: 'Anita Break', employmentType: 'permanent' },
      randomUUID(),
    );
    written.employeeId = created.id;
    const address = {
      line1: TYPED.addressLine,
      line2: null,
      municipality: 'Lalitpur',
      district: 'Lalitpur',
      province: 'Bagmati',
      country: 'NP',
    };
    await employees.updatePersonal(created.id, {
      expectedVersion: created.version!,
      personal: {
        gender: 'female',
        dateOfBirth: TYPED.dateOfBirth,
        personalEmail: TYPED.personalEmail,
        personalPhone: TYPED.personalPhone,
        currentAddress: address,
        permanentAddress: address,
        emergencyContact: { name: 'Ram Break', relationship: 'Brother', phone: '+977-1-5550000' },
      },
    });
    await identifiers.set(created.id, 'pan', { value: TYPED.identityNumber });
    const account = await bank.create(
      created.id,
      {
        bankName: 'Nabil Bank',
        branch: 'Thamel',
        accountName: 'Anita Break',
        accountNumber: TYPED.accountNumber,
        isPrimary: true,
      },
      randomUUID(),
    );
    written.accountId = account.id;
    const { rows: ids } = await ownerPool.query<{ id: string }>(
      'SELECT id FROM app.employee_identifiers WHERE employee_id = $1',
      [created.id],
    );
    written.identifierId = ids[0]!.id;

    const { rows } = await ownerPool.query<{ action: string; image: string }>(
      `SELECT action, concat_ws(' ', before::text, after::text, meta::text) AS image
         FROM audit.audit_events WHERE entity_id::text = ANY($1::text[])`,
      [[written.employeeId, written.identifierId, written.accountId]],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows)
      for (const [name, value] of Object.entries(TYPED))
        expect(row.image, `${row.action} holds ${name}`).not.toContain(value);
  });

  it("A2 an audit-only reader sees no value of an employee's rows", async () => {
    const finance = principalWith(new Map([['audit.read', 'all']]));
    const items = await audit.list(scope, { entityType: 'employees', limit: 200 });
    const visible = peopleEventsVisibleTo(finance, eventsVisibleTo(finance, items));

    // The trail holds the employee's rows; the filter may drop them or blank them, and neither shows a value.
    expect(items.some((item) => item.entityId === written.employeeId)).toBe(true);
    for (const item of visible.filter((event) => event.entityId === written.employeeId)) {
      expect(item.before ?? null).toBeNull();
      expect(item.after ?? null).toBeNull();
      expect(item.meta ?? null).toBeNull();
    }
  });
});
