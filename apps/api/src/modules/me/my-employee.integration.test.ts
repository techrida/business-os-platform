// Integration test of the caller's own employee record and work summary (P7 unit H02, tests M1 to M4): GET
// /v1/me/employee and GET /v1/me/work-summary on a real Postgres, with the controllers built by hand and the request
// context bound as the HTTP pipeline binds it. Real: migrations, bos_app queries, EmployeesService,
// EmployeeBankAccountsService, EmployeesCaller (reads the request store), WorkSummaryService with the profile tile,
// AuditService, FieldCipher (a test keyring). Faked: the HTTP request (the request store is bound by hand).
// Run: pnpm --filter @bos/api exec vitest run src/modules/me/my-employee.integration.test.ts
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { MyEmployeeDtoSchema, type Permission, type Scope } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, employees, scoped } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { FieldKeyring } from '../../platform/config/config';
import { FieldCipher } from '../../platform/crypto/field-cipher';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import type { ApprovalsService } from '../approvals/requests.service';
import { EmployeeBankAccountsService } from '../employees/employee-bank-accounts.service';
import { EmployeesCaller } from '../employees/employees.caller';
import { EmployeeProfileTileProvider } from '../employees/employees.my-work';
import { EmployeesService } from '../employees/employees.service';
import { MyEmployeeController } from './my-employee.controller';
import { WorkSummaryController } from './work-summary.controller';
import { WorkSummaryService } from './work-summary.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { StructureReadService } from '../employees/structure/structure-read.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
let idpOrgId = '';
let hrUserId = '';
let myEmployee: MyEmployeeController;
let workSummary: WorkSummaryController;
let bankForHr: EmployeeBankAccountsService;
let structureReads: StructureReadService;
let reportingLine: ReportingLineService;

/** A principal of `userId` in the shared entity with `grants`. */
function principalOf(
  userId: string,
  grants: [Permission, Scope][],
  orgKind: Principal['orgKind'] = 'staff',
): Principal {
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    ...scope,
    orgKind,
    partyId: null,
    idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map(grants),
  };
}

/** Runs `fn` as an HTTP request of `p` would: identity and principal bound in a fresh request store. */
function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('it-my-employee', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

const OWN_RECORD: [Permission, Scope][] = [
  ['employee.read', 'own'],
  ['employee.personal.read', 'own'],
  ['employee.bank.read', 'own'],
];

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
  hrUserId = (await createStaffUser(appPool, { ...scope, idpOrgId })).userId;

  const audit = new AuditService(db);
  const cipher = new FieldCipher(new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]])));
  const caller = new EmployeesCaller();
  reportingLine = new ReportingLineService();
  structureReads = new StructureReadService(db, caller, reportingLine);
  const employeesService = new EmployeesService(db, caller, audit, structureReads);
  const summary = new WorkSummaryService(db, new ReportingLineService(), {
    inboxCount: () => Promise.resolve({ count: 0 }),
  } as unknown as ApprovalsService);
  summary.registerProvider(new EmployeeProfileTileProvider(db, caller, employeesService));
  myEmployee = new MyEmployeeController(
    db,
    employeesService,
    new EmployeeBankAccountsService(db, caller, cipher, audit, employeesService),
    structureReads,
    reportingLine,
  );
  workSummary = new WorkSummaryController(db, summary, employeesService);

  // HR adds bank accounts through its own caller (no request store needed).
  const hrCaller = {
    current: () => ({
      scope,
      actor: { kind: 'user' as const, id: hrUserId, correlationId: 'test-corr' },
      principal: principalOf(hrUserId, [
        ['employee.bank.read', 'all'],
        ['employee.bank.write', 'all'],
      ]),
    }),
  };
  bankForHr = new EmployeeBankAccountsService(
    db,
    hrCaller,
    cipher,
    audit,
    new EmployeesService(
      db,
      hrCaller,
      audit,
      new StructureReadService(db, hrCaller, new ReportingLineService()),
    ),
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

/** A new staff login of the shared entity. */
const newStaffUser = async () => (await createStaffUser(appPool, { ...scope, idpOrgId })).userId;

/** An active employee row of `userId` written straight to the table; returns its id. */
async function insertEmployee(userId: string, employeeNo: string): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo,
        legalName: 'Anita Break',
        employmentType: 'permanent',
        status: 'active',
        joinDate: '2026-01-05',
        dateOfBirth: '1991-04-17',
        userId,
      })
      .returning({ id: employees.id });
    return row!.id;
  });
}

describe('GET /v1/me/employee and GET /v1/me/work-summary', () => {
  it('M1 a staff user with no employee record gets an empty answer', async () => {
    const userId = await newStaffUser();
    const answer = await asCaller(principalOf(userId, OWN_RECORD), () => myEmployee.get());
    expect(answer).toEqual({
      employee: null,
      bankAccounts: [],
      lineManager: null,
      directReportCount: 0,
    });
  });

  it('M2 an employee reads their own record with the own grants', async () => {
    const userId = await newStaffUser();
    const employeeId = await insertEmployee(userId, 'E-0002');
    await bankForHr.create(
      employeeId,
      {
        bankName: 'Nabil Bank',
        branch: 'Thamel',
        accountName: 'Anita Break',
        accountNumber: '0012 3456 7890',
        isPrimary: true,
      },
      randomUUID(),
    );

    const answer = await asCaller(principalOf(userId, OWN_RECORD), () => myEmployee.get());

    expect(MyEmployeeDtoSchema.parse(answer)).toEqual(answer);
    expect(answer.employee?.id).toBe(employeeId);
    expect(answer.employee).toHaveProperty('dateOfBirth', '1991-04-17');
    expect(answer.bankAccounts).toHaveLength(1);
  });

  it('M5 returns no record when ownership ends during a supplementary read', async () => {
    const userId = await newStaffUser();
    const employeeId = await insertEmployee(userId, 'E-M5');
    await bankForHr.create(
      employeeId,
      {
        bankName: 'Nabil Bank',
        branch: 'Thamel',
        accountName: 'Anita Break',
        accountNumber: '9912 3456 7890',
        isPrimary: true,
      },
      randomUUID(),
    );

    let signalLookup!: () => void;
    const lookupReady = new Promise<void>((resolve) => {
      signalLookup = resolve;
    });
    let continueLookup!: () => void;
    const lookupGate = new Promise<void>((resolve) => {
      continueLookup = resolve;
    });
    const summariesFor = structureReads.summariesFor.bind(structureReads);
    let paused = false;
    const lookup = vi.spyOn(structureReads, 'summariesFor').mockImplementation(async (...args) => {
      if (!paused) {
        paused = true;
        signalLookup();
        await lookupGate;
      }
      return summariesFor(...args);
    });

    const response = asCaller(principalOf(userId, OWN_RECORD), () => myEmployee.get());
    await lookupReady;
    try {
      await withTx(db, scope, systemActor('test'), async (tx) => {
        await tx
          .update(employees)
          .set({ userId: null, legalName: 'Renamed After Unlink' })
          .where(scoped(scope).where(employees, eq(employees.id, employeeId)));
      });
    } finally {
      continueLookup();
    }

    await expect(response).resolves.toEqual({
      employee: null,
      bankAccounts: [],
      lineManager: null,
      directReportCount: 0,
    });
    lookup.mockRestore();
  });

  it('M6 returns no record when the employee exits after toDto during direct-report lookup', async () => {
    const userId = await newStaffUser();
    const employeeId = await insertEmployee(userId, 'E-M6');

    let signalLookup!: () => void;
    const lookupReady = new Promise<void>((resolve) => {
      signalLookup = resolve;
    });
    let continueLookup!: () => void;
    const lookupGate = new Promise<void>((resolve) => {
      continueLookup = resolve;
    });
    const directReportsOf = reportingLine.directReportsOf.bind(reportingLine);
    let paused = false;
    const lookup = vi
      .spyOn(reportingLine, 'directReportsOf')
      .mockImplementation(async (...args) => {
        if (!paused) {
          paused = true;
          signalLookup();
          await lookupGate;
        }
        return directReportsOf(...args);
      });

    const response = asCaller(principalOf(userId, OWN_RECORD), () => myEmployee.get());
    await lookupReady;
    try {
      await withTx(db, scope, systemActor('test'), async (tx) => {
        await tx
          .update(employees)
          .set({ status: 'exited', exitDate: '2026-01-31', exitReason: 'Concurrent exit' })
          .where(scoped(scope).where(employees, eq(employees.id, employeeId)));
      });
    } finally {
      continueLookup();
    }

    await expect(response).resolves.toEqual({
      employee: null,
      bankAccounts: [],
      lineManager: null,
      directReportCount: 0,
    });
    lookup.mockRestore();
  });

  it('M3 a portal caller is refused', async () => {
    const portal = principalOf(randomUUID(), [], 'customer');
    await expect(asCaller(portal, () => myEmployee.get())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(asCaller(portal, () => workSummary.get())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('M4 the work summary lists the profile tile for an employee only', async () => {
    const withRecord = await newStaffUser();
    const employeeId = await insertEmployee(withRecord, 'E-0004');
    const withoutRecord = await newStaffUser();

    const mine = await asCaller(principalOf(withRecord, OWN_RECORD), () => workSummary.get());
    expect(mine.employeeId).toBe(employeeId);
    expect(mine.tiles[0]?.key).toBe('profile');
    expect(mine.team).toBeNull();

    const none = await asCaller(principalOf(withoutRecord, OWN_RECORD), () => workSummary.get());
    expect(none).toEqual({ employeeId: null, tiles: [], team: null });
  });
});
