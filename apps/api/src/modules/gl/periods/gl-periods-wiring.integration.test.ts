// Integration test S14 (R-17): compiles the real GlPeriodsModule and proves missing close checks block live
// hard close with close_check_missing, naming the missing key(s), and an installed notApplicable check passes.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  GL_PERIOD_REOPEN_DOCUMENT_TYPE,
  PERIOD_CLOSE_ITEM_KEYS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Global, HttpException, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditModule } from '../../../platform/audit/audit.module';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB, type Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import type { TxScope } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlPosterService } from '../engine/gl-poster.service';
import { CloseCheckRegistry } from './close-check.registry';
import { GlPeriodsCaller } from './gl-periods.caller';
import { GlPeriodsController } from './gl-periods.controller';
import { GlPeriodsModule } from './gl-periods.module';
import { GlPeriodError, GlPeriodsService, type PeriodCloseHook } from './gl-periods.service';
import { GL_PERIOD_REOPEN_WORKFLOW_SPEC } from './gl-periods.rules';

// F05's wiring test runs without F25's checklist. This stand-in applies the registry rules F05's step 4 had
// (R-17: a missing key, then a failing check). The real hook is GlCloseService (P7 unit F25).
function registryOnlyHook(checks: CloseCheckRegistry): PeriodCloseHook {
  return {
    async beforeHardClose(tx, scope, period) {
      const results = await checks.runAll(tx, scope, {
        id: period.id,
        startDate: period.startDate,
        endDate: period.endDate,
      });
      const missing = results
        .filter((r) => !r.registered)
        .map((r) => r.key)
        .join(',');
      if (missing)
        throw new GlPeriodError(
          'close_check_missing',
          `No close check is installed for ${missing}`,
          {
            keys: missing,
          },
        );
      const failed = results.filter((r) => !r.result.ok);
      if (failed.length > 0) {
        throw new GlPeriodError(
          'period_has_blockers',
          `${failed.length} close check(s) are not done`,
          { keys: failed.map((f) => f.key).join(',') },
        );
      }
    },
    async afterHardClose() {},
    async afterReopenApproved() {},
  };
}

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let controller: GlPeriodsController;
let registry: CloseCheckRegistry;
let scope: TxScope;
let finance1 = '';
let finance2 = '';
let idpOrgId = '';

const current: { userId: string; role: RoleKey } = { userId: '', role: 'finance' };
const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'gl-periods-wiring-test' },
    principal: {
      userId: current.userId,
      zitadelUserId: `z-${current.userId}`,
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId,
      roles: [current.role],
      departmentId: null,
      status: 'active',
      grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[current.role])) as Map<
        Permission,
        Scope
      >,
    } satisfies Principal,
  }),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
  finance1 = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['finance'] })).userId;
  finance2 = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['finance'] })).userId;
  const founder = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['founder'] }))
    .userId;

  const audit = new AuditService(db);
  const directory = {
    userIdsWithRole: vi.fn((_s: TxScope, role: string) =>
      Promise.resolve(role === 'founder' ? [founder] : [finance1, finance2]),
    ),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };
  const notify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  const approvals = new ApprovalsService(db, audit, notify, directory, caller, () => new Date());
  const events = new EventsService();
  const roleCache = new RoleCache(db);

  @Global()
  @Module({
    providers: [
      { provide: DB, useValue: db },
      { provide: EventsService, useValue: events },
      { provide: RoleCache, useValue: roleCache },
      { provide: TenantRunner, useValue: new TenantRunner(db) },
    ],
    exports: [DB, EventsService, RoleCache, TenantRunner],
  })
  class TestGlobalsModule {}

  @Module({
    providers: [{ provide: AuditService, useValue: audit }],
    exports: [AuditService],
  })
  class TestAuditModule {}

  @Module({
    providers: [{ provide: ApprovalsService, useValue: approvals }],
    exports: [ApprovalsService],
  })
  class TestApprovalsModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [TestGlobalsModule, GlPeriodsModule],
  })
    .overrideModule(AuditModule)
    .useModule(TestAuditModule)
    .overrideModule(ApprovalsModule)
    .useModule(TestApprovalsModule)
    .overrideProvider(GlPeriodsCaller)
    .useValue(caller)
    .overrideProvider(GlPosterService)
    .useValue({ unpostedCount: vi.fn(() => Promise.resolve(0)) })
    .overrideProvider(NotifyService)
    .useValue({ notifyUser: vi.fn(), notifyRole: vi.fn() })
    .compile();
  await moduleRef.init();

  controller = moduleRef.get(GlPeriodsController);
  registry = moduleRef.get(CloseCheckRegistry);
  moduleRef.get(GlPeriodsService).setCloseHook(registryOnlyHook(registry));

  current.userId = founder;
  current.role = 'founder';
  const admin = new ApprovalsAdminService(db, audit, caller, () => new Date());
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => new Date());
  await admin.createWorkflow({
    key: GL_PERIOD_REOPEN_DOCUMENT_TYPE,
    name: 'Period reopen',
    spec: GL_PERIOD_REOPEN_WORKFLOW_SPEC,
  });
  await publisher.publish(GL_PERIOD_REOPEN_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

  const client = await ownerPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
              set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'test', true),
              set_config('bos.correlation_id', 'test', true)`,
      [scope.tenantId, scope.organizationId],
    );
    await client.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by)
       VALUES ($1, $2, 'live', now(), $3)`,
      [scope.tenantId, scope.organizationId, finance1],
    );
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('GlPeriodsModule close-check wiring (R-17)', () => {
  it('refuses a hard close while a required close check is not installed, naming the key', async () => {
    current.userId = finance1;
    current.role = 'finance';
    const year = await controller.createYear(randomUUID(), { fiscalYear: '2082/83' });
    const soft = await controller.softClose(year.periods[0]!.id, randomUUID(), {
      expectedVersion: year.periods[0]!.version,
    });

    current.userId = finance2;
    const allMissing = await controller
      .hardClose(soft.id, randomUUID(), { expectedVersion: soft.version })
      .catch((e: unknown) => e);
    if (!(allMissing instanceof HttpException)) throw new Error('expected HttpException');
    expect(allMissing.getStatus()).toBe(409);
    const allKeys = PERIOD_CLOSE_ITEM_KEYS.join(',');
    expect(allMissing.getResponse()).toMatchObject({
      code: 'close_check_missing',
      message: `No close check is installed for ${allKeys}`,
      details: { keys: allKeys },
    });
    expect((await controller.listYears())[0]!.periods[0]!.status).toBe('soft_closed');

    for (const k of PERIOD_CLOSE_ITEM_KEYS) {
      if (k === 'inventory') continue;
      registry.register({
        key: k,
        run: () => Promise.resolve({ ok: true, blockers: 0, detail: 'Done' }),
      });
    }
    const oneMissing = await controller
      .hardClose(soft.id, randomUUID(), { expectedVersion: soft.version })
      .catch((e: unknown) => e);
    if (!(oneMissing instanceof HttpException)) throw new Error('expected HttpException');
    expect(oneMissing.getStatus()).toBe(409);
    expect(oneMissing.getResponse()).toMatchObject({
      code: 'close_check_missing',
      details: { keys: 'inventory' },
    });

    registry.register({
      key: 'inventory',
      run: () =>
        Promise.resolve({
          ok: true,
          blockers: 0,
          detail: 'Stock valuation is not used',
          notApplicable: true,
        }),
    });
    const closed = await controller.hardClose(soft.id, randomUUID(), {
      expectedVersion: soft.version,
    });
    expect(closed.status).toBe('hard_closed');
  });
});
