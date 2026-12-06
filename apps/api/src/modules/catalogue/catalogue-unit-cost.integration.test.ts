// A stock item's unit cost comes from its entity's stock cost pool (P7 unit S22, AC-11, hand-off of S20). Real:
// migrations, bos_app queries, the stock ledger service and CatalogueItemsService. Faked: nothing on the read path.
// Run: pnpm --filter @bos/api exec vitest run src/modules/catalogue/catalogue-unit-cost.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Db } from '../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../platform/db/tx';
import { EventsService } from '../../platform/events/events.service';
import { NoopSerialRegisterAdapter } from '../inventory/ports/noop-serial-register.adapter';
import { NoopStockAvailabilityAdapter } from '../inventory/ports/noop-stock-availability.adapter';
import { StockLedgerService } from '../inventory/stock/stock-ledger.service';
import { kathmanduDay } from '../quotations/reference/reference.types';
import type { CatalogueCaller } from './catalogue.caller';
import { CatalogueItemsService } from './catalogue-items.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scope: TxScope;
let userId = '';
let service: CatalogueItemsService;
const ids = { pooled: '', empty: '', service: '' };

async function insertId(query: ReturnType<typeof sql>): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    return result.rows[0]?.id ?? '';
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  ({ userId } = await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId }));

  const unitId = await insertId(
    sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scope.tenantId}, 'pcs') RETURNING id`,
  );
  const categoryId = await insertId(
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scope.tenantId}, 'NET', 'Networking') RETURNING id`,
  );
  const item = (code: string, itemType: 'stock' | 'service', standardCost: string | null) =>
    insertId(
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id, category_id, standard_cost)
          VALUES (${scope.tenantId}, ${code}, ${code}, ${itemType}, ${unitId},
                  ${itemType === 'stock' ? categoryId : null}, ${standardCost})
          RETURNING id`,
    );
  ids.pooled = await item('CAB-01', 'stock', null);
  ids.empty = await item('CAB-02', 'stock', null);
  ids.service = await item('SRV-01', 'service', '500.00');
  const warehouseId = await insertId(
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scope.tenantId}, ${scope.organizationId}, 'WH', 'WH', true) RETURNING id`,
  );
  const locationId = await insertId(
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseId}, 'MAIN', 'Main', 'storage')
        RETURNING id`,
  );

  const actor = { kind: 'user' as const, id: userId, correlationId: `test-${randomUUID()}` };
  const ledger = new StockLedgerService(new NoopSerialRegisterAdapter());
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
          itemId: ids.pooled,
          place: { warehouseId, locationId, batchId: null },
          quantity: '3',
          valueNpr: '100.00',
        },
      ],
    ),
  );

  const noCaller = {
    current: () => {
      throw new Error('the read port must not read the request caller');
    },
  } as unknown as CatalogueCaller;
  service = new CatalogueItemsService(
    db,
    noCaller,
    new AuditService(db),
    new EventsService(),
    new NoopStockAvailabilityAdapter(),
  );
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('catalogue unit cost', () => {
  it("shows a stock item's unit cost from its pool", async () => {
    expect((await service.getItem(scope, ids.pooled))?.unitCostNpr).toBe('33.33');
    expect((await service.getItem(scope, ids.empty))?.unitCostNpr).toBeNull();
    expect((await service.getItem(scope, ids.service))?.unitCostNpr).toBe('500.00');
    const many = await service.getItems(scope, [ids.pooled, ids.empty, ids.service]);
    expect(Object.fromEntries(many.map((r) => [r.id, r.unitCostNpr]))).toEqual({
      [ids.pooled]: '33.33',
      [ids.empty]: null,
      [ids.service]: '500.00',
    });
  });
});
