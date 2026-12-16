// G1 (P7 unit F25, R-17): hard close is refused when no close checklist hook is installed.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/gl/periods/gl-periods.hook.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  PERIOD_CLOSE_ITEM_KEYS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB, type Db } from '../../../platform/db/db.module';
import { type TxScope } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlPosterService } from '../engine/gl-poster.service';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { PostingLoaderRegistry } from '../engine/posting-loader.registry';
import { CloseCheckRegistry } from './close-check.registry';
import { GlPeriodReopenSubject } from './gl-period-reopen.subject';
import { GlPeriodsCaller } from './gl-periods.caller';
import { GlPeriodsController } from './gl-periods.controller';
import { GlPeriodsService } from './gl-periods.service';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let audit: AuditService;
let approvals: ApprovalsService;
let controller: GlPeriodsController;

interface World {
  scope: TxScope;
  idpOrgId: string;
  finance1: string;
  finance2: string;
  founder: string;
}

const current: { world: World | null; userId: string; role: RoleKey } = {
  world: null,
  userId: '',
  role: 'finance',
};

function as(w: World, userId: string, role: RoleKey = 'finance'): void {
  current.world = w;
  current.userId = userId;
  current.role = role;
}

const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...current.world!.scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: current.world!.idpOrgId,
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[current.role])) as Map<Permission, Scope>,
});

const caller = {
  current: () => ({
    scope: current.world!.scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'gl-periods-hook-test' },
    principal: principalNow(),
  }),
};

const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};

const directory = {
  userIdsWithRole: vi.fn(() => Promise.resolve([])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

const key = () => randomUUID();

async function asSystem(w: World, work: (c: PoolClient) => Promise<unknown>): Promise<void> {
  const c = await ownerPool.connect();
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': w.scope.tenantId,
      'bos.organization_id': w.scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:gl-periods-hook-test',
      'bos.correlation_id': randomUUID(),
    })) {
      await c.query('SELECT set_config($1, $2, true)', [k, v]);
    }
    await work(c);
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function setBooksLive(w: World): Promise<void> {
  await asSystem(w, (c) =>
    c.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, current_generation)
       VALUES ($1, $2, 'live', now(), $3::uuid, 1)
       ON CONFLICT (tenant_id, organization_id) DO UPDATE
         SET state = 'live', opened_at = now(), opened_by = $3::uuid`,
      [w.scope.tenantId, w.scope.organizationId, w.finance1],
    ),
  );
}

async function newWorld(): Promise<World> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };
  const staff = async (roleKey: string) =>
    (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: [roleKey] })).userId;
  const w: World = {
    scope,
    idpOrgId,
    finance1: await staff('finance'),
    finance2: await staff('finance'),
    founder: await staff('founder'),
  };
  await setBooksLive(w);
  as(w, w.finance1);
  return w;
}

async function countClosedEvents(w: World, periodId: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app.domain_events
     WHERE tenant_id = $1 AND type = 'fiscal_period.closed' AND entity_id = $2`,
    [w.scope.tenantId, periodId],
  );
  return rows[0]!.n;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 6 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  audit = new AuditService(db);
  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => new Date());
  const events = new EventsService();
  const checks = new CloseCheckRegistry();
  for (const itemKey of PERIOD_CLOSE_ITEM_KEYS) {
    checks.register({
      key: itemKey,
      run: () => Promise.resolve({ ok: true, blockers: 0, detail: 'Done' }),
    });
  }
  const roleCache = new RoleCache(db);
  const moduleRef = await Test.createTestingModule({
    controllers: [GlPeriodsController],
    providers: [
      GlPeriodsService,
      { provide: DB, useValue: db },
      { provide: GlPeriodsCaller, useValue: caller },
      { provide: AuditService, useValue: audit },
      { provide: ApprovalsService, useValue: approvals },
      { provide: EventsService, useValue: events },
      { provide: CloseCheckRegistry, useValue: checks },
      {
        provide: GlPosterService,
        useValue: new GlPosterService(
          {} as never,
          {} as never,
          new PostingLoaderRegistry(),
          new PostingGateRegistry(),
          {} as never,
          {} as never,
        ),
      },
      { provide: RoleCache, useValue: roleCache },
    ],
  }).compile();
  const periodsService = moduleRef.get(GlPeriodsService);
  approvals.registerSubject(new GlPeriodReopenSubject(periodsService));
  controller = moduleRef.get(GlPeriodsController);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('hard close without a close checklist hook', () => {
  it('hard close is refused when no close checklist hook is installed', async () => {
    const w = await newWorld();
    as(w, w.finance1, 'finance');
    const year = await controller.createYear(key(), { fiscalYear: '2082/83' });
    const first = year.periods[0]!;
    const soft = await controller.softClose(first.id, key(), {
      expectedVersion: first.version,
    });
    expect(soft.status).toBe('soft_closed');

    as(w, w.finance2, 'finance');
    const refused = controller.hardClose(soft.id, key(), { expectedVersion: soft.version });
    await expect(refused).rejects.toThrow(/close checklist hook/);

    const { rows } = await ownerPool.query<{ status: string }>(
      'SELECT status FROM app.fiscal_periods WHERE id = $1',
      [soft.id],
    );
    expect(rows[0]?.status).toBe('soft_closed');
    expect(await countClosedEvents(w, soft.id)).toBe(0);
  });
});
