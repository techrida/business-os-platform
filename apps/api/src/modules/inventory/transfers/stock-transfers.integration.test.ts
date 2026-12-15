// Draft transfer validation against real PostgreSQL, scoped tenants and the service layer.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { CreateStockTransferBody } from '@bos/contracts';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import { SerialRegisterService } from '../stock/serials/serial-register.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { StockTransfersService } from './stock-transfers.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let service: StockTransfersService;
let w1: { id: string; main: string; quarantine: string; transit: string };
let w2: { id: string; main: string; quarantine: string; transit: string };
let w3: { id: string; main: string; quarantine: string; transit: string };
let foreignLocation = '';
let cab = '';
let svc = '';

const current: { scope: TxScope; grants: Principal['grants'] } = {
  scope: { tenantId: '', organizationId: '' },
  grants: new Map([
    ['inventory.stock.read', 'all'],
    ['inventory.stock.move', 'all'],
  ]),
};
const caller = {
  current: () => ({
    scope: current.scope,
    actor: {
      kind: 'user' as const,
      id: fixture.ownerUserId,
      correlationId: `test-${randomUUID()}`,
    },
    principal: {
      userId: fixture.ownerUserId,
      zitadelUserId: 'z-user-1',
      ...current.scope,
      orgKind: 'staff' as const,
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active' as const,
      grants: current.grants,
    } satisfies Principal,
  }),
} as unknown as ConstructorParameters<typeof StockTransfersService>[1];

async function insertId(scope: TxScope, query: ReturnType<typeof sql>): Promise<string> {
  return withTx(db, scope, systemActor('s31-test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    const id = result.rows[0]?.id;
    if (!id) throw new Error('fixture: insert returned no id');
    return id;
  });
}

async function createWarehouse(scope: TxScope, code: string, retired = false) {
  const id = await insertId(
    scope,
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, status, retired_at)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${code}, ${code}, ${retired ? 'retired' : 'active'}, ${retired ? new Date() : null}) RETURNING id`,
  );
  const main = await insertId(
    scope,
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${id}, ${`MAIN-${code}`}, 'Main', 'storage') RETURNING id`,
  );
  const quarantine = await insertId(
    scope,
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${id}, ${`QUARANTINE-${code}`}, 'Quarantine', 'quarantine') RETURNING id`,
  );
  const transit = await insertId(
    scope,
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${id}, ${`TRANSIT-${code}`}, 'In transit', 'transit') RETURNING id`,
  );
  return { id, main, quarantine, transit };
}

async function createItem(
  scope: TxScope,
  code: string,
  itemType: 'stock' | 'service',
): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const unitId = await insertId(
    scope,
    sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scope.tenantId} AND code = 'pcs'`,
  );
  const categoryId = await insertId(
    scope,
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scope.tenantId}, ${`CAT-${suffix}`}, 'Hardware') RETURNING id`,
  );
  return insertId(
    scope,
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id, category_id)
        VALUES (${scope.tenantId}, ${`${code}-${suffix}`}, ${code}, ${itemType}, ${unitId}, ${categoryId}) RETURNING id`,
  );
}

async function refusal(work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    const response = error.getResponse() as { code?: string; message?: string };
    return { status: error.getStatus(), code: response.code, message: response.message };
  }
  throw new Error('expected a refusal');
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool }) as QuotationFixtureDb;
  fixture = await seedQuotationFixture(db);
  scopeA = { tenantId: fixture.tenantId, organizationId: fixture.entityId };
  scopeB = { tenantId: fixture.tenantId, organizationId: fixture.otherEntityId };
  current.scope = scopeA;
  w1 = await createWarehouse(scopeA, 'W1');
  w2 = await createWarehouse(scopeA, 'W2');
  w3 = await createWarehouse(scopeA, 'W3', true);
  const foreignWarehouse = await createWarehouse(scopeB, 'WB');
  foreignLocation = foreignWarehouse.main;
  cab = await createItem(scopeA, 'CAB', 'stock');
  svc = await createItem(scopeA, 'SVC', 'service');
  service = new StockTransfersService(
    db as Db,
    caller,
    new StockLedgerService(new SerialRegisterService()),
    new NumberingService(),
    new AuditService(db as Db),
  );
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('creates a draft and checks warehouses, locations and items', () => {
  it('creates a draft and checks warehouses, locations and items', async () => {
    const body: CreateStockTransferBody = {
      fromWarehouseId: w1.id,
      toWarehouseId: w2.id,
      lines: [{ itemId: cab, fromLocationId: w1.main, quantity: '3' }],
    };
    const key = randomUUID();
    const created = await service.create(body, key);
    expect(created).toMatchObject({ status: 'draft', number: null });
    expect(created.lines[0]).toMatchObject({
      fromLocationId: w1.main,
      toLocationId: null,
      quantity: '3.0000',
    });
    expect((await service.create(body, key)).id).toBe(created.id);

    const rejected = async (input: typeof body, message: string) => {
      expect(await refusal(() => service.create(input, randomUUID()))).toMatchObject({
        status: 422,
        message,
      });
    };
    await rejected(
      { ...body, lines: [{ ...body.lines[0]!, fromLocationId: w2.main }] },
      'Choose a from location in W1.',
    );
    await rejected(
      { ...body, lines: [{ ...body.lines[0]!, fromLocationId: w1.transit }] },
      'Choose a from location in W1.',
    );
    await rejected(
      { ...body, lines: [{ ...body.lines[0]!, fromLocationId: w1.quarantine }] },
      'Stock in quarantine moves only inside its warehouse.',
    );

    const internal = await service.create(
      {
        fromWarehouseId: w1.id,
        toWarehouseId: w1.id,
        lines: [
          { itemId: cab, fromLocationId: w1.quarantine, toLocationId: w1.main, quantity: '1' },
        ],
      },
      randomUUID(),
    );
    expect(internal.status).toBe('draft');
    await rejected(
      { ...body, lines: [{ ...body.lines[0]!, toLocationId: w2.transit }] },
      'Choose a to location in W2.',
    );
    await rejected(
      { ...body, lines: [{ ...body.lines[0]!, toLocationId: w1.main }] },
      'A line cannot move stock to the place it is already in.',
    );
    await rejected({ ...body, fromWarehouseId: w3.id }, 'This warehouse is retired.');
    expect(
      await refusal(() =>
        service.create({ ...body, lines: [{ ...body.lines[0]!, itemId: svc }] }, randomUUID()),
      ),
    ).toMatchObject({ status: 422, code: 'item_not_stock' });
    expect(
      await refusal(() =>
        service.create(
          { ...body, lines: [{ ...body.lines[0]!, fromLocationId: foreignLocation }] },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 404, message: 'Location not found' });
  });
});
