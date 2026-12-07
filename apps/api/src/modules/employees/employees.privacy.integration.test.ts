// Who sees the employee record (P7 unit H05, test M3): the five employee rows of "Who sees what"
// (plan parts/design-people.md:440-446), run through the People privacy matrix helper. The manager viewer is left out;
// H04 adds it. Real: migrations, bos_app queries (no-RLS test role), EmployeesService.findRow and toDto, can().
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/employees.privacy.integration.test.ts
import 'reflect-metadata';

import { createStaffUser, createTenantWithEntity, employeeIdentifiers, employees } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { can, type Principal } from '../../platform/authz/can';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import {
  definePrivacyRows,
  PRIVACY_VIEWER_ROLES,
  PRIVACY_VIEWERS,
  runPrivacyMatrix,
  type PrivacyOutcome,
  type PrivacyViewer,
  type PrivacyWorld,
} from '../../test/people-privacy-matrix';
import type { EmployeesCaller } from './employees.caller';
import { employeeResource } from './employees.rules';
import { EmployeesService } from './employees.service';
import { ReportingLineService } from './structure/reporting-line.service';
import { StructureReadService } from './structure/structure-read.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

interface EmployeeWorld extends PrivacyWorld {
  employeeId: string;
  employees: EmployeesService;
  db: Db;
}

let testDb: TestDatabase;
let appPool: Pool;
let world: EmployeeWorld | undefined;

// findRow and toDto take the principal as an argument; nothing here asks the caller who is calling.
const caller = {
  current: () => {
    throw new Error('the matrix passes its principal explicitly');
  },
} as unknown as EmployeesCaller;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  const db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const userIds = {} as Record<PrivacyViewer, string>;
  for (const viewer of PRIVACY_VIEWERS) {
    const { userId } = await createStaffUser(appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: [PRIVACY_VIEWER_ROLES[viewer]],
    });
    userIds[viewer] = userId;
  }

  const employeeId = await withTx(db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo: 'E-0001',
        userId: userIds.self,
        legalName: 'Anita Break',
        employmentType: 'permanent',
        status: 'active',
        joinDate: '2025-01-05',
        gender: 'female',
        dateOfBirth: '1990-04-02',
        personalEmail: 'anita@example.com',
      })
      .returning({ id: employees.id });
    await tx.insert(employeeIdentifiers).values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      employeeId: row!.id,
      kind: 'pan',
      valueEnc: Buffer.from('dummy-cipher-bytes'),
      last4: '6789',
      updatedBy: userIds.hr,
    });
    return row!.id;
  });

  const employeesService = new EmployeesService(
    db,
    caller,
    new AuditService(db),
    new StructureReadService(db, caller, new ReportingLineService()),
  );
  world = { scope, userIds, employeeId, employees: employeesService, db };
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

/** Reads the subject's row and its DTO as `principal`, and answers what `seen` says about them. */
function probeWith(
  seen: (
    dto: Record<string, unknown>,
    principal: Principal,
    row: Parameters<typeof employeeResource>[0],
  ) => boolean,
) {
  return async (w: EmployeeWorld, _viewer: PrivacyViewer, principal: Principal) =>
    await withTx(
      w.db,
      w.scope,
      systemActor('test'),
      async (tx): Promise<PrivacyOutcome> => {
        const row = await w.employees.findRow(tx, w.scope, w.employeeId, false);
        const dto = (await w.employees.toDto(tx, principal, row!)) as Record<string, unknown>;
        return seen(dto, principal, row!) ? 'sees' : 'hidden';
      },
      { audit: 'lazy' },
    );
}

const ROWS = definePrivacyRows<EmployeeWorld>([
  {
    data: 'Directory line (name, position, department, manager)',
    expect: {
      self: 'sees',
      hr: 'sees',
      finance: 'sees',
      accountant: 'sees',
      management: 'sees',
      founder: 'sees',
      other_staff: 'sees',
    },
    probe: probeWith(
      (dto, principal) => can(principal, 'employee.directory.read').allowed && 'displayName' in dto,
    ),
  },
  {
    data: 'Employee number, work contact, employment details and history',
    expect: {
      self: 'sees',
      hr: 'sees',
      finance: 'sees',
      accountant: 'hidden',
      management: 'sees',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe: probeWith((dto) => 'employeeNo' in dto),
  },
  {
    data: 'Personal data',
    expect: {
      self: 'sees',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe: probeWith((dto) => 'dateOfBirth' in dto),
  },
  {
    data: 'Identifiers (PAN and others)',
    expect: {
      self: 'sees',
      hr: 'sees',
      finance: 'sees',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe: probeWith((dto) => 'identifiers' in dto),
  },
  {
    data: 'Bank account',
    expect: {
      self: 'sees',
      hr: 'sees',
      finance: 'sees',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe: probeWith(
      (_dto, principal, row) => can(principal, 'employee.bank.read', employeeResource(row)).allowed,
    ),
  },
]);

runPrivacyMatrix(
  'employee record',
  () => {
    if (world === undefined) throw new Error('the employee privacy world was not built');
    return world;
  },
  ROWS,
);
