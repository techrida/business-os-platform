// Wiring test of LeaveModule (P7 unit H11, test W14): Nest builds the real module with its imports on a real Postgres,
// and its start hook registers the work calendar's gender lookup, the two people.daily steps and the leave tile.
// Faked: the request store (test callers replace LeaveCaller and WorkCalendarCaller), NotifyModule (its queue needs
// Valkey) and ApprovalsModule (the work summary's inbox count; never read here).
// Run: pnpm --filter @bos/api exec vitest run src/modules/leave/leave.module.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity, employees } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { PeopleDailyService } from '../employees/people-daily.service';
import { WorkSummaryService } from '../me/work-summary.service';
import { HolidaysService } from '../work-calendar/holidays.service';
import { WorkCalendarCaller } from '../work-calendar/work-calendar.caller';
import { WorkCalendarService } from '../work-calendar/work-calendar.service';
import { DocumentsCoreModule } from '../../platform/documents/documents.core.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { CoreConfig } from '../../platform/config/config';
import { LeaveCaller } from './leave.caller';
import { LeaveModule } from './leave.module';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let seedPool: Pool;
let db: Db;
let scope: TxScope;
let hrUserId = '';
let moduleRef: TestingModule;

const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: hrUserId, correlationId: 'test-corr' },
    principal: {
      userId: hrUserId,
      zitadelUserId: 'z-hr-1',
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active',
      grants: new Map([
        ['leave.read', 'all'],
        ['calendar.manage', 'all'],
      ]),
    } satisfies Principal,
  }),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  seedPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(seedPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  hrUserId = (await createStaffUser(seedPool, { ...scope, idpOrgId: tenant.idpOrgId })).userId;

  @Global()
  @Module({
    providers: [
      { provide: DB, useValue: db },
      {
        provide: CoreConfig,
        useValue: {
          FILES_ROOT: 'test-files',
          VALKEY_URL: 'redis://127.0.0.1:1',
          DOCUMENTS_SCAN_MODE: 'off',
        },
      },
    ],
    exports: [DB, CoreConfig],
  })
  class TestPlatformModule {}

  @Module({
    providers: [{ provide: DocumentsService, useValue: { registerOwner: vi.fn() } }],
    exports: [DocumentsService],
  })
  class TestDocumentsCoreModule {}
  @Module({
    providers: [{ provide: DocumentsService, useValue: { registerOwner: vi.fn() } }],
    exports: [DocumentsService],
  })
  class TestDocumentsModule {}

  @Module({ providers: [{ provide: NotifyService, useValue: {} }], exports: [NotifyService] })
  class TestNotifyModule {}

  @Module({
    providers: [{ provide: ApprovalsService, useValue: { registerSubject: vi.fn() } }],
    exports: [ApprovalsService],
  })
  class TestApprovalsModule {}

  moduleRef = await Test.createTestingModule({ imports: [TestPlatformModule, LeaveModule] })
    .overrideModule(NotifyModule)
    .useModule(TestNotifyModule)
    .overrideModule(ApprovalsModule)
    .useModule(TestApprovalsModule)
    .overrideModule(DocumentsCoreModule)
    .useModule(TestDocumentsCoreModule)
    .overrideModule(DocumentsModule)
    .useModule(TestDocumentsModule)
    .overrideProvider(LeaveCaller)
    .useValue(caller)
    .overrideProvider(WorkCalendarCaller)
    .useValue(caller)
    .compile();
  await moduleRef.init();
});

afterAll(async () => {
  await moduleRef?.close();
  await appPool?.end();
  await seedPool?.end();
  await testDb?.drop();
});

describe('LeaveModule', () => {
  it('W14 the module registers the gender lookup, the two daily steps and the tile', async () => {
    const employeeId = await withTx(
      drizzle({ client: seedPool }),
      scope,
      systemActor('test'),
      async (tx) => {
        const [row] = await tx
          .insert(employees)
          .values({
            ...scope,
            employeeNo: 'E-0001',
            legalName: 'Seed Person',
            employmentType: 'permanent',
            status: 'active',
            gender: 'female',
            joinDate: '2020-01-01',
          })
          .returning({ id: employees.id });
        return row!.id;
      },
    );
    await moduleRef.get(HolidaysService).create(
      {
        holidayDate: '2026-12-08',
        name: 'Women Day',
        kind: 'public',
        audience: 'female',
        halfDay: false,
      },
      randomUUID(),
    );

    const calendar = moduleRef.get(WorkCalendarService);
    const counted = await withTx(
      db,
      scope,
      systemActor('test'),
      (tx) => calendar.workingDaysBetween(tx, scope, '2026-12-06', '2026-12-12', { employeeId }),
      READ_ONLY,
    );
    expect(counted.days).toBe('5.00');
    expect(() => calendar.registerGenderLookup({ genderOf: () => Promise.resolve(null) })).toThrow(
      'already registered',
    );

    const daily: unknown = moduleRef.get(PeopleDailyService);
    const steps = (daily as { steps: Map<string, { order: number }> }).steps;
    expect(steps.get('leave.accrual')?.order).toBe(50);
    expect(steps.get('leave.year_close')?.order).toBe(60);

    const summary: unknown = moduleRef.get(WorkSummaryService);
    const tiles = (summary as { providers: Map<string, unknown> }).providers;
    expect(tiles.has('leave')).toBe(true);
  });
});
