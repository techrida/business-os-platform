// Integration test of warehouses and their locations on a real Postgres (unit S21): create with the three default
// locations, idempotent replay, audit, the default flag, retire rules, unique codes, stale versions, entity scoping
// and listing. Real: migrations, bos_app queries, the service and AuditService. Faked: the caller (no HTTP request).
// The test database's entities are made after migration, so each one starts with no warehouse.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/warehouses/warehouses.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { WarehouseViewSchema, type WarehouseView } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { WarehousesService } from './warehouses.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let tenantId = '';
let actingUserId = '';

const MANAGER: Principal['grants'] = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.warehouse.manage', 'all'],
]);
/** Who calls: an active staff user holding both warehouse grants, in the entity a test sets. */
const current: { scope: TxScope; grants: Principal['grants'] } = {
  scope: { tenantId: '', organizationId: '' },
  grants: MANAGER,
};
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: actingUserId, correlationId: 'test-corr' },
    principal: {
      userId: actingUserId,
      zitadelUserId: 'z-user-1',
      ...current.scope,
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

let service: WarehousesService;

/** A new legal entity of the test tenant, with no warehouse. */
async function newEntity(): Promise<TxScope> {
  const id = randomUUID();
  await withTx(
    db,
    { tenantId, organizationId: id },
    systemActor('test'),
    async (tx) =>
      await tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
      ),
  );
  return { tenantId, organizationId: id };
}

/** Acts in a fresh entity for the rest of the test and returns it. */
async function inFreshEntity(): Promise<TxScope> {
  current.scope = await newEntity();
  return current.scope;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  tenantId = tenant.tenantId;
  const { userId } = await createStaffUser(appPool, {
    tenantId,
    organizationId: tenant.organizationId,
    idpOrgId: tenant.idpOrgId,
  });
  actingUserId = userId;
  current.scope = { tenantId, organizationId: tenant.organizationId };

  service = new WarehousesService(db, caller, new AuditService(db));
});

beforeEach(() => {
  current.grants = MANAGER;
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

/** The service's own events; the table triggers also write `<table>.insert/update` rows, which are left out. */
async function auditActions(entityId: string, prefix: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    'SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action LIKE $2 ORDER BY id',
    [entityId, `${prefix}.%`],
  );
  return rows.map((r) => r.action);
}

interface Refusal {
  status?: number | undefined;
  code?: string | undefined;
  message?: string | undefined;
}

/** The HTTP status and `code` of a refused call. */
async function refusal(run: () => Promise<unknown>): Promise<Refusal> {
  try {
    await run();
  } catch (error) {
    const e = error as {
      getStatus?: () => number;
      getResponse?: () => { code?: string; message?: string } | string;
    };
    if (e.getStatus === undefined) throw error;
    const response = e.getResponse?.();
    return typeof response === 'object'
      ? { status: e.getStatus(), code: response.code, message: response.message }
      : { status: e.getStatus(), message: response };
  }
  throw new Error('expected a refusal');
}

const create = (code: string, name = code, extra: { isDefault?: boolean } = {}) =>
  service.create({ code, name, ...extra }, randomUUID());

async function defaultIds(scope: TxScope): Promise<string[]> {
  const { rows } = await ownerPool.query<{ id: string }>(
    'SELECT id FROM app.warehouses WHERE organization_id = $1 AND is_default',
    [scope.organizationId],
  );
  return rows.map((r) => r.id);
}

describe('warehouses', () => {
  it('creates a warehouse with its three locations, replays the same key and writes one audit event per row', async () => {
    await inFreshEntity();
    const key = randomUUID();
    const first = await service.create({ code: 'WH1', name: 'One' }, key);
    const again = await service.create({ code: 'WH1', name: 'One' }, key);
    expect(again.id).toBe(first.id);
    expect(WarehouseViewSchema.parse(first)).toEqual(first);
    expect(first.locations.map((l) => [l.code, l.kind])).toEqual([
      ['MAIN', 'storage'],
      ['QUARANTINE', 'quarantine'],
      ['TRANSIT', 'transit'],
    ]);
    expect(await auditActions(first.id, 'inventory.warehouse')).toEqual([
      'inventory.warehouse.created',
    ]);
    const locationEvents = await Promise.all(
      first.locations.map((l) => auditActions(l.id, 'inventory.location')),
    );
    expect(locationEvents).toEqual([
      ['inventory.location.created'],
      ['inventory.location.created'],
      ['inventory.location.created'],
    ]);
  });

  it('the first warehouse of an entity becomes the default, and making another the default moves the flag', async () => {
    const scope = await inFreshEntity();
    const first = await create('A1');
    expect(first.isDefault).toBe(true);
    const second = await create('A2');
    expect(second.isDefault).toBe(false);

    const moved = await service.update(
      second.id,
      { isDefault: true, expectedVersion: 1 },
      randomUUID(),
    );
    expect(moved.isDefault).toBe(true);
    const old = await service.get(first.id);
    expect(old.isDefault).toBe(false);
    expect(old.version).toBe(first.version + 1);
    expect(await defaultIds(scope)).toEqual([second.id]);
  });

  it('refuses to retire the default warehouse and retires another with its version', async () => {
    await inFreshEntity();
    const main = await create('R1');
    const other = await create('R2');
    expect(
      await refusal(() => service.retire(main.id, { expectedVersion: main.version }, randomUUID())),
    ).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'The default warehouse cannot be retired. Make another warehouse the default first.',
    });
    const retired = await service.retire(
      other.id,
      { expectedVersion: other.version },
      randomUUID(),
    );
    expect(retired.status).toBe('retired');
    expect(
      await refusal(() =>
        service.retire(other.id, { expectedVersion: retired.version }, randomUUID()),
      ),
    ).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'This warehouse is retired',
    });
  });

  it('answers 409 for a code used again in any case, and for a stale version', async () => {
    await inFreshEntity();
    const row = await create('WH9');
    expect(await refusal(() => create('wh9'))).toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'A warehouse with this code already exists in this company',
    });
    expect(
      await refusal(() => service.update(row.id, { name: 'X', expectedVersion: 99 }, randomUUID())),
    ).toMatchObject({ status: 409 });
  });

  it('answers 404 for a warehouse or location of another entity', async () => {
    await inFreshEntity();
    const theirs = await create('B1');
    const location = theirs.locations[0]!;
    await inFreshEntity();
    const calls: (() => Promise<unknown>)[] = [
      () => service.get(theirs.id),
      () => service.update(theirs.id, { name: 'X', expectedVersion: 1 }, randomUUID()),
      () => service.retire(theirs.id, { expectedVersion: 1 }, randomUUID()),
      () => service.createLocation(theirs.id, { code: 'S1', name: 'S1' }, randomUUID()),
      () =>
        service.updateLocation(
          theirs.id,
          location.id,
          { name: 'X', expectedVersion: 1 },
          randomUUID(),
        ),
    ];
    for (const call of calls) {
      expect(await refusal(call)).toMatchObject({ status: 404, code: 'not_found' });
    }
  });

  it('adds a storage location and keeps quarantine and transit fixed', async () => {
    await inFreshEntity();
    const wh = await create('L1');
    const shelf = await service.createLocation(
      wh.id,
      { code: 'SHELF1', name: 'Shelf 1' },
      randomUUID(),
    );
    expect(shelf.kind).toBe('storage');
    expect(
      await refusal(() =>
        service.createLocation(wh.id, { code: 'shelf1', name: 'Again' }, randomUUID()),
      ),
    ).toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'A location with this code already exists in this warehouse',
    });
    const quarantine = wh.locations.find((l) => l.kind === 'quarantine')!;
    expect(
      await refusal(() =>
        service.updateLocation(
          wh.id,
          quarantine.id,
          { status: 'retired', expectedVersion: 1 },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 409,
      code: 'invalid_transition',
      message: 'The quarantine and in-transit locations cannot be retired',
    });

    const retired = await service.updateLocation(
      wh.id,
      shelf.id,
      { status: 'retired', expectedVersion: shelf.version },
      randomUUID(),
    );
    expect(retired.status).toBe('retired');
    const restored = await service.updateLocation(
      wh.id,
      shelf.id,
      { status: 'active', expectedVersion: retired.version },
      randomUUID(),
    );
    expect(restored.status).toBe('active');
    expect(await auditActions(shelf.id, 'inventory.location')).toEqual([
      'inventory.location.created',
      'inventory.location.retired',
      'inventory.location.updated',
    ]);
  });

  it('refuses changes to a retired warehouse', async () => {
    await inFreshEntity();
    await create('X1');
    const other = await create('X2');
    const retired = await service.retire(
      other.id,
      { expectedVersion: other.version },
      randomUUID(),
    );
    const retiredMessage = {
      status: 409,
      code: 'invalid_transition',
      message: 'This warehouse is retired',
    };
    expect(
      await refusal(() =>
        service.update(other.id, { name: 'Y', expectedVersion: retired.version }, randomUUID()),
      ),
    ).toMatchObject(retiredMessage);
    expect(
      await refusal(() =>
        service.createLocation(other.id, { code: 'S9', name: 'S9' }, randomUUID()),
      ),
    ).toMatchObject(retiredMessage);
  });

  it('lists by status, the default first', async () => {
    await inFreshEntity();
    const a = await create('ZZ', 'Last by code');
    const b = await create('AA', 'First by code');
    const c = await create('MM', 'Middle');
    await service.retire(c.id, { expectedVersion: c.version }, randomUUID());

    const all: WarehouseView[] = await service.list({});
    expect(all.map((w) => w.id)).toEqual([a.id, b.id, c.id]);
    expect(all[0]?.isDefault).toBe(true);
    const active = await service.list({ status: ['active'] });
    expect(active.map((w) => w.id)).toEqual([a.id, b.id]);
  });
});
