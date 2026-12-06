// The daily stock reconcile against a real Postgres (P7 unit S22, AC-13): clean data gives no mismatch; a balance
// changed behind the triggers' back is audited and the Founder gets one notice per entity and day. Real: migrations,
// the stock ledger service, TenantRunner, AuditService and (last part) NotifyService with a stub user directory.
// The sweep reads every tenant of the shared container; only this file's tenant holds stock.
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/stock-reconcile.sweeper.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { UserDirectory } from '../../../platform/authz/user-directory';
import type { CoreConfig } from '../../../platform/config/config';
import type { Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { kathmanduDay } from '../../quotations/reference/reference.types';
import { NoopSerialRegisterAdapter } from '../ports/noop-serial-register.adapter';
import { StockLedgerService } from './stock-ledger.service';
import { StockReconcileSweeper } from './stock-reconcile.sweeper';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** 12:00 on 2026-12-06 in Kathmandu. */
const FIXED = new Date('2026-12-06T06:15:00.000Z');
const DAY = '2026-12-06';

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
let founderId = '';

async function insertId(query: ReturnType<typeof sql>): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    return result.rows[0]?.id ?? '';
  });
}

async function mismatchAudits(): Promise<{ meta: { expected?: string; found?: string } }[]> {
  const { rows } = await ownerPool.query<{ meta: { expected?: string; found?: string } }>(
    `SELECT meta FROM audit.audit_events WHERE tenant_id = $1 AND action = 'inventory.stock.reconcile_mismatch'`,
    [scope.tenantId],
  );
  return rows;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  ({ userId: founderId } = await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId }));

  const unitId = await insertId(
    sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scope.tenantId}, 'pcs') RETURNING id`,
  );
  const categoryId = await insertId(
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scope.tenantId}, 'HW', 'Hardware') RETURNING id`,
  );
  const itemId = await insertId(
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id, category_id)
        VALUES (${scope.tenantId}, 'CAB', 'Cable', 'stock', ${unitId}, ${categoryId}) RETURNING id`,
  );
  const warehouseId = await insertId(
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'WH', 'WH', true) RETURNING id`,
  );
  const locationId = await insertId(
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseId}, 'MAIN', 'Main', 'storage')
        RETURNING id`,
  );
  const ledger = new StockLedgerService(new NoopSerialRegisterAdapter());
  const actor = { kind: 'user' as const, id: founderId, correlationId: `test-${randomUUID()}` };
  await withTx(db, scope, actor, (tx) =>
    ledger.postIn(
      tx,
      scope,
      actor,
      { sourceType: 'receipt', sourceId: randomUUID(), occurredOn: kathmanduDay(new Date()) },
      [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId,
          place: { warehouseId, locationId, batchId: null },
          quantity: '3',
          valueNpr: '300.00',
        },
      ],
    ),
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('StockReconcileSweeper', () => {
  it('finds no mismatch on clean data and reports a tampered balance once a day', async () => {
    const notifyRole = vi.fn(() => Promise.resolve());
    const spied = new StockReconcileSweeper(new TenantRunner(db), new AuditService(db), {
      notifyRole,
    } as unknown as NotifyService);

    const clean = await spied.sweep(FIXED);
    expect(clean).toMatchObject({ mismatches: 0, failed: 0 });
    expect(clean.entities).toBeGreaterThanOrEqual(1);
    expect(await mismatchAudits()).toEqual([]);
    expect(notifyRole).not.toHaveBeenCalled();

    // The owner holds the write right bos_app lacks; the audit trigger needs the actor settings.
    const c = await ownerPool.connect();
    try {
      await c.query('BEGIN');
      for (const [key, value] of [
        ['bos.actor_kind', 'system'],
        ['bos.actor_id', 'test'],
        ['bos.correlation_id', `reconcile-test:${randomUUID()}`],
        ['bos.tenant_id', scope.tenantId],
        ['bos.organization_id', scope.organizationId],
      ]) {
        await c.query('SELECT set_config($1, $2, true)', [key, value]);
      }
      await c.query('UPDATE app.stock_balances SET quantity = quantity + 1 WHERE tenant_id = $1', [
        scope.tenantId,
      ]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }

    const tampered = await spied.sweep(FIXED);
    expect(tampered.mismatches).toBeGreaterThanOrEqual(1);
    expect(await mismatchAudits()).toContainEqual({
      meta: expect.objectContaining({
        expected: '3.0000',
        found: '4.0000',
        kind: 'quantity',
      }) as Record<string, unknown>,
    });
    expect(notifyRole).toHaveBeenCalledWith(
      expect.anything(),
      'founder',
      expect.objectContaining({ dedupeKey: `inventory.reconcile:${scope.organizationId}:${DAY}` }),
    );

    const directory = {
      userIdsWithRole: () => Promise.resolve([founderId]),
    } as unknown as UserDirectory;
    const notify = new NotifyService(db, {} as CoreConfig, directory, {} as Queue);
    const real = new StockReconcileSweeper(new TenantRunner(db), new AuditService(db), notify);
    await real.sweep(FIXED);
    await real.sweep(FIXED);
    const { rows } = await ownerPool.query<{ user_id: string }>(
      'SELECT user_id FROM app.notifications WHERE tenant_id = $1 AND dedupe_key = $2',
      [scope.tenantId, `inventory.reconcile:${scope.organizationId}:${DAY}`],
    );
    expect(rows).toEqual([{ user_id: founderId }]);
  });

  it('still checks an entity whose stored balances and pools are all gone', async () => {
    const c = await ownerPool.connect();
    try {
      await c.query('BEGIN');
      for (const [key, value] of [
        ['bos.actor_kind', 'system'],
        ['bos.actor_id', 'test'],
        ['bos.correlation_id', `reconcile-test:${randomUUID()}`],
        ['bos.tenant_id', scope.tenantId],
        ['bos.organization_id', scope.organizationId],
      ]) {
        await c.query('SELECT set_config($1, $2, true)', [key, value]);
      }
      await c.query('DELETE FROM app.stock_balances WHERE tenant_id = $1', [scope.tenantId]);
      await c.query('DELETE FROM app.stock_item_costs WHERE tenant_id = $1', [scope.tenantId]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const sweeper = new StockReconcileSweeper(new TenantRunner(db), new AuditService(db), {
      notifyRole: vi.fn(() => Promise.resolve()),
    } as unknown as NotifyService);
    const result = await sweeper.sweep(FIXED);
    expect(result).toMatchObject({ failed: 0, mismatches: 3 });
    // Only this sweep finds pool mismatches: the tamper above changed a balance, not a pool.
    const kinds = (await mismatchAudits()).map((a) => (a.meta as { kind?: string }).kind);
    expect(kinds).toEqual(expect.arrayContaining(['cost_quantity', 'cost_value']));
  });
});
