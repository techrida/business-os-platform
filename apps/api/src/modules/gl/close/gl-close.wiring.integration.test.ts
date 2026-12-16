// G2 (P7 unit F25, R-17): the real close module with the inventory check omitted refuses hard close naming inventory.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/close/gl-close.wiring.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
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

import { AuditModule } from '../../../platform/audit/audit.module';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB, type Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import type { TxScope } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { StockCloseReadService } from '../../payables/bills/stock-match/stock-close-read.service';
import { StockMatchModule } from '../../payables/bills/stock-match/stock-match.module';
import { GlPosterService } from '../engine/gl-poster.service';
import { CloseCheckRegistry } from '../periods/close-check.registry';
import { GlPeriodsCaller } from '../periods/gl-periods.caller';
import { GlPeriodsController } from '../periods/gl-periods.controller';
import { GlPeriodsModule } from '../periods/gl-periods.module';
import { registerPassingChecks } from './close-checks.test-helpers';
import { GlCloseCaller } from './gl-close.caller';
import { GlCloseController } from './gl-close.controller';
import { GlCloseModule } from './gl-close.module';
import { GlCloseService } from './gl-close.service';
import { InventoryCloseCheck } from './inventory.check';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let periods: GlPeriodsController;
let closeCtl: GlCloseController;
let registry: CloseCheckRegistry;
let scope: TxScope;
let finance1 = '';
let finance2 = '';
let idpOrgId = '';

const current: { userId: string; role: RoleKey } = { userId: '', role: 'finance' };
const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'gl-close-wiring-test' },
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

  const audit = new AuditService(db);
  const directory = {
    userIdsWithRole: vi.fn((_s: TxScope, role: string) =>
      Promise.resolve(role === 'finance' ? [finance1, finance2] : []),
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

  @Module({
    providers: [{ provide: StockCloseReadService, useValue: {} }],
    exports: [StockCloseReadService],
  })
  class TestStockMatchModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [TestGlobalsModule, GlPeriodsModule, GlCloseModule],
  })
    .overrideModule(AuditModule)
    .useModule(TestAuditModule)
    .overrideModule(ApprovalsModule)
    .useModule(TestApprovalsModule)
    .overrideModule(StockMatchModule)
    .useModule(TestStockMatchModule)
    .overrideProvider(GlPeriodsCaller)
    .useValue(caller)
    .overrideProvider(GlCloseCaller)
    .useValue(caller)
    .overrideProvider(GlPosterService)
    .useValue({ unpostedCount: vi.fn(() => Promise.resolve(0)) })
    .overrideProvider(NotifyService)
    .useValue({ notifyUser: vi.fn(), notifyRole: vi.fn() })
    .overrideProvider(InventoryCloseCheck)
    .useValue({})
    .compile();
  await moduleRef.init();

  periods = moduleRef.get(GlPeriodsController);
  closeCtl = moduleRef.get(GlCloseController);
  registry = moduleRef.get(CloseCheckRegistry);
  registerPassingChecks(registry, ['inventory']);
  // The real close service installed its hook on init.
  moduleRef.get(GlCloseService);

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
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, current_generation)
       VALUES ($1, $2, 'live', now(), $3, 1)`,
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

describe('GlCloseModule close-check wiring (R-17)', () => {
  it('the real close module with the inventory check omitted refuses hard close naming inventory', async () => {
    current.userId = finance1;
    current.role = 'finance';
    const year = await periods.createYear(randomUUID(), { fiscalYear: '2082/83' });
    const first = year.periods[0]!;
    const soft = await periods.softClose(first.id, randomUUID(), {
      expectedVersion: first.version,
    });

    current.userId = finance2;
    let dto = await closeCtl.getChecklist(soft.id);
    for (const item of dto.items) {
      if (item.key === 'inventory') continue;
      dto = await closeCtl.sign(soft.id, item.key, randomUUID(), {
        expectedVersion: item.version,
      });
    }
    const refused = await periods
      .hardClose(soft.id, randomUUID(), { expectedVersion: soft.version })
      .catch((e: unknown) => e);
    if (!(refused instanceof HttpException)) throw new Error('expected HttpException');
    expect(refused.getStatus()).toBe(409);
    expect(refused.getResponse()).toMatchObject({
      code: 'close_check_missing',
      message: 'No close check is installed for inventory',
      details: { keys: 'inventory' },
    });
    current.userId = finance1;
    expect((await periods.listYears())[0]!.periods[0]!.status).toBe('soft_closed');
  });
});
