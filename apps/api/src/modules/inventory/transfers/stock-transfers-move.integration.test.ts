// Stock movement behavior for transfers (P7 unit S31) against real PostgreSQL and StockLedgerService.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  createStaffUser,
  createTenantWithEntity,
  stockBalances,
  stockItemCosts,
  stockMovements,
  stockSerialEvents,
  stockSerials,
} from '@bos/db';
import type { CreateStockTransferBody } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import {
  systemActor,
  type Actor,
  type DbTransaction,
  type TxScope,
  withTx,
} from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { kathmanduDay } from '../../quotations/reference/reference.types';
import { SerialRegisterService } from '../stock/serials/serial-register.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { sourceNumbers } from '../stock/source-numbers';
import type { StockPlace } from '../stock/stock-ledger.types';
import { failure } from '../test/harness';
import { StockTransfersService } from './stock-transfers.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let userId = '';
let unitId = '';
let categoryId = '';
let service: StockTransfersService;
let w1: {
  id: string;
  code: string;
  main: string;
  shelf: string;
  quarantine: string;
  transit: string;
};
let w2: {
  id: string;
  code: string;
  main: string;
  shelf: string;
  quarantine: string;
  transit: string;
};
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
    actor: actor(),
    principal: {
      userId,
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

function actor(): Actor {
  return { kind: 'user', id: userId, correlationId: `s31-${randomUUID()}` };
}

function run<T>(fn: (tx: DbTransaction) => Promise<T>, scope: TxScope = scopeA): Promise<T> {
  return withTx(db, scope, actor(), async (tx) => await fn(tx));
}

const today = () => kathmanduDay(new Date());

async function insertId(scope: TxScope, query: ReturnType<typeof sql>): Promise<string> {
  return withTx(db, scope, systemActor('s31-test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    const id = result.rows[0]?.id;
    if (!id) throw new Error('fixture: insert returned no id');
    return id;
  });
}

async function createWarehouse(
  scope: TxScope,
  code: string,
  defaultWarehouse = false,
  retired = false,
) {
  const id = await insertId(
    scope,
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default, status, retired_at)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${code}, ${code}, ${defaultWarehouse}, ${retired ? 'retired' : 'active'}, ${retired ? new Date() : null}) RETURNING id`,
  );
  const location = async (suffix: string, kind: 'storage' | 'quarantine' | 'transit') =>
    insertId(
      scope,
      sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${id}, ${`${code}-${suffix}`}, ${suffix}, ${kind}) RETURNING id`,
    );
  const [main, shelf, quarantine, transit] = await Promise.all([
    location('MAIN', 'storage'),
    location('SHELF', 'storage'),
    location('QUARANTINE', 'quarantine'),
    location('TRANSIT', 'transit'),
  ]);
  return { id, code, main, shelf, quarantine, transit };
}

async function newItem(
  tracking: 'none' | 'serial' | 'batch' = 'none',
  itemType: 'stock' | 'service' = 'stock',
) {
  const code = `${tracking.toUpperCase()}-${randomUUID().slice(0, 8)}`;
  return insertId(
    scopeA,
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scopeA.tenantId}, ${code}, ${code}, ${itemType}, ${tracking}, ${unitId}, ${categoryId}) RETURNING id`,
  );
}

const place = (
  warehouseId: string,
  locationId: string,
  batchId: string | null = null,
): StockPlace => ({
  warehouseId,
  locationId,
  batchId,
});

async function postStock(
  itemId: string,
  quantity: string,
  valueNpr: string,
  target: StockPlace,
  newSerials?: { serialNo: string; costNpr: string }[],
) {
  return run((tx) =>
    ledger.postIn(
      tx,
      scopeA,
      actor(),
      {
        sourceType: 'receipt',
        sourceId: randomUUID(),
        occurredOn: today(),
      },
      [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId,
          place: target,
          quantity,
          valueNpr,
          ...(newSerials === undefined ? {} : { newSerials }),
        },
      ],
    ),
  );
}

const ledger = new StockLedgerService(new SerialRegisterService());

async function createTransfer(input: {
  itemId: string;
  fromWarehouseId?: string;
  toWarehouseId?: string;
  fromLocationId?: string;
  toLocationId?: string;
  quantity: string;
  serialIds?: string[];
  batchId?: string;
}) {
  const fromWarehouseId = input.fromWarehouseId ?? w1.id;
  const toWarehouseId = input.toWarehouseId ?? w2.id;
  return service.create(
    {
      fromWarehouseId,
      toWarehouseId,
      lines: [
        {
          itemId: input.itemId,
          fromLocationId: input.fromLocationId ?? w1.main,
          ...(input.toLocationId === undefined ? {} : { toLocationId: input.toLocationId }),
          ...(input.batchId === undefined ? {} : { batchId: input.batchId }),
          quantity: input.quantity,
          ...(input.serialIds === undefined ? {} : { serialIds: input.serialIds }),
        },
      ],
    },
    randomUUID(),
  );
}

async function balance(itemId: string, target: StockPlace): Promise<string> {
  const [row] = await run((tx) =>
    tx
      .select({ quantity: stockBalances.quantity })
      .from(stockBalances)
      .where(
        sql`${stockBalances.itemId} = ${itemId} and ${stockBalances.locationId} = ${target.locationId} and ${stockBalances.batchId} is not distinct from ${target.batchId}`,
      ),
  );
  return row?.quantity ?? '0.0000';
}

async function cost(itemId: string) {
  const [row] = await run((tx) =>
    tx
      .select({ quantity: stockItemCosts.quantity, valueNpr: stockItemCosts.valueNpr })
      .from(stockItemCosts)
      .where(sql`${stockItemCosts.itemId} = ${itemId}`),
  );
  return row;
}

async function movements(sourceId: string) {
  return run((tx) =>
    tx
      .select({
        movementType: stockMovements.movementType,
        locationId: stockMovements.locationId,
        quantity: stockMovements.quantity,
        valueNpr: stockMovements.valueNpr,
      })
      .from(stockMovements)
      .where(
        sql`${stockMovements.sourceType} = 'stock_transfer' and ${stockMovements.sourceId} = ${sourceId}`,
      )
      .orderBy(stockMovements.movementSeq),
  );
}

async function transferAuditActions(id: string): Promise<string[]> {
  const result = await ownerPool.query<{ action: string }>(
    "SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'inventory.transfer.%' ORDER BY seq",
    [id],
  );
  return result.rows.map((row) => row.action);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool.on('error', () => undefined);
  ownerPool.on('error', () => undefined);
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  ({ userId } = await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId }));
  const entityB = randomUUID();
  await withTx(
    db,
    { tenantId: tenant.tenantId, organizationId: entityB },
    systemActor('s31-test'),
    async (tx) =>
      tx.execute(sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
      VALUES (${entityB}, ${tenant.tenantId}, ${entityB}, 'B', ${`B-${entityB}`}, 'B', false)`),
  );
  scopeB = { tenantId: tenant.tenantId, organizationId: entityB };
  current.scope = scopeA;
  unitId = await insertId(
    scopeA,
    sql`INSERT INTO app.sales_units (tenant_id, code)
    VALUES (${scopeA.tenantId}, 'pcs') RETURNING id`,
  );
  categoryId = await insertId(
    scopeA,
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
    VALUES (${scopeA.tenantId}, ${`HW-${randomUUID().slice(0, 8)}`}, 'Hardware') RETURNING id`,
  );
  w1 = await createWarehouse(scopeA, `W1-${randomUUID().slice(0, 4)}`, true);
  w2 = await createWarehouse(scopeA, `W2-${randomUUID().slice(0, 4)}`);
  service = new StockTransfersService(
    db,
    caller,
    ledger,
    new NumberingService(),
    new AuditService(db),
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('between warehouses the stock goes through transit and comes out whole, at the same value', () => {
  it('between warehouses the stock goes through transit and comes out whole, at the same value', async () => {
    const cab = await newItem();
    await postStock(cab, '10', '1000.00', place(w1.id, w1.main));
    const transfer = await createTransfer({ itemId: cab, quantity: '4' });
    const dispatched = await service.dispatch(
      transfer.id,
      { dispatchedOn: today(), expectedVersion: transfer.version },
      randomUUID(),
    );
    expect(dispatched.status).toBe('dispatched');
    expect(dispatched.number).toMatch(/^TRF-/);
    expect(await balance(cab, place(w1.id, w1.main))).toBe('6.0000');
    expect(await balance(cab, place(w2.id, w2.transit))).toBe('4.0000');
    expect(await movements(transfer.id)).toEqual([
      expect.objectContaining({
        movementType: 'transfer_out',
        locationId: w1.main,
        quantity: '-4.0000',
        valueNpr: '0.00',
      }),
      expect.objectContaining({
        movementType: 'transfer_in',
        locationId: w2.transit,
        quantity: '4.0000',
        valueNpr: '0.00',
      }),
    ]);
    expect(await cost(cab)).toMatchObject({ quantity: '10.0000', valueNpr: '1000.00' });

    const receiveBody = {
      receivedOn: today(),
      expectedVersion: dispatched.version,
      lines: [{ lineId: dispatched.lines[0]!.id, toLocationId: w2.main }],
    };
    const receiveKey = randomUUID();
    const received = await service.receive(transfer.id, receiveBody, receiveKey);
    expect(received.status).toBe('received');
    expect(received.lines[0]?.toLocationId).toBe(w2.main);
    expect(await balance(cab, place(w2.id, w2.transit))).toBe('0.0000');
    expect(await balance(cab, place(w2.id, w2.main))).toBe('4.0000');
    expect(await balance(cab, place(w1.id, w1.main))).toBe('6.0000');
    expect(await cost(cab)).toMatchObject({ quantity: '10.0000', valueNpr: '1000.00' });
    expect((await movements(transfer.id)).map((movement) => movement.valueNpr)).toEqual([
      '0.00',
      '0.00',
      '0.00',
      '0.00',
    ]);
    expect(await transferAuditActions(transfer.id)).toEqual([
      'inventory.transfer.dispatched',
      'inventory.transfer.received',
    ]);
    expect(
      await run((tx) =>
        sourceNumbers(tx, scopeA, [{ sourceType: 'stock_transfer', sourceId: transfer.id }]),
      ),
    ).toEqual(new Map([[`stock_transfer:${transfer.id}`, received.number!]]));
    expect((await service.receive(transfer.id, receiveBody, receiveKey)).id).toBe(transfer.id);
    expect((await service.receive(transfer.id, receiveBody, receiveKey)).status).toBe('received');
  });
});

describe('stock in transit cannot be issued, delivered or moved again from its old place', () => {
  it('stock in transit cannot be issued, delivered or moved again from its old place', async () => {
    const cab = await newItem();
    await postStock(cab, '10', '1000.00', place(w1.id, w1.main));
    const transfer = await createTransfer({ itemId: cab, quantity: '4' });
    const dispatched = await service.dispatch(
      transfer.id,
      { dispatchedOn: today(), expectedVersion: 1 },
      randomUUID(),
    );
    const issueFailure = await failure(
      run((tx) =>
        ledger.postOut(
          tx,
          scopeA,
          actor(),
          {
            sourceType: 'stock_issue',
            sourceId: randomUUID(),
            occurredOn: today(),
          },
          [
            {
              sourceLineId: randomUUID(),
              movementType: 'issue',
              itemId: cab,
              place: place(w1.id, w1.main),
              quantity: '7',
            },
          ],
        ),
      ),
    );
    expect(issueFailure).toMatchObject({ status: 409, code: 'stock_insufficient' });

    const tooMuch = await createTransfer({ itemId: cab, quantity: '7' });
    expect(
      await failure(
        service.dispatch(tooMuch.id, { dispatchedOn: today(), expectedVersion: 1 }, randomUUID()),
      ),
    ).toMatchObject({
      status: 409,
      code: 'stock_insufficient',
    });
    expect(
      await failure(
        service.create(
          {
            fromWarehouseId: w2.id,
            toWarehouseId: w1.id,
            lines: [{ itemId: cab, fromLocationId: w2.transit, quantity: '1' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422 });

    const draft = await createTransfer({ itemId: cab, quantity: '1' });
    expect(
      await failure(
        service.receive(
          draft.id,
          {
            receivedOn: today(),
            expectedVersion: draft.version,
            lines: [{ lineId: draft.lines[0]!.id, toLocationId: w2.main }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });
    const missingLineTransfer = await createTransfer({ itemId: cab, quantity: '1' });
    const inTransit = await service.dispatch(
      missingLineTransfer.id,
      { dispatchedOn: today(), expectedVersion: 1 },
      randomUUID(),
    );
    expect(
      await failure(
        service.receive(
          inTransit.id,
          {
            receivedOn: today(),
            expectedVersion: inTransit.version,
            lines: [],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'Choose a location for every line.' });
    const yesterday = new Date(`${today()}T00:00:00Z`);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    expect(
      await failure(
        service.receive(
          inTransit.id,
          {
            receivedOn: yesterday.toISOString().slice(0, 10),
            expectedVersion: inTransit.version,
            lines: [{ lineId: inTransit.lines[0]!.id, toLocationId: w2.main }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 422,
      message: 'The receive date cannot be before the dispatch date.',
    });
    expect(dispatched.status).toBe('dispatched');
  });
});

describe('inside one warehouse the move is one step', () => {
  it('inside one warehouse the move is one step', async () => {
    const cab = await newItem();
    await postStock(cab, '5', '500.00', place(w1.id, w1.main));
    const transfer = await createTransfer({
      itemId: cab,
      fromWarehouseId: w1.id,
      toWarehouseId: w1.id,
      fromLocationId: w1.main,
      toLocationId: w1.shelf,
      quantity: '2',
    });
    const moved = await service.dispatch(
      transfer.id,
      { dispatchedOn: today(), expectedVersion: 1 },
      randomUUID(),
    );
    expect(moved.status).toBe('received');
    expect(moved.dispatchedOn).toBe(moved.receivedOn);
    expect(moved.number).toMatch(/^TRF-/);
    expect(await balance(cab, place(w1.id, w1.main))).toBe('3.0000');
    expect(await balance(cab, place(w1.id, w1.shelf))).toBe('2.0000');
    expect(await balance(cab, place(w1.id, w1.transit))).toBe('0.0000');
    expect(await movements(transfer.id)).toHaveLength(2);
    expect(await transferAuditActions(transfer.id)).toEqual([
      'inventory.transfer.dispatched',
      'inventory.transfer.received',
    ]);
    expect(
      await service
        .create(
          {
            fromWarehouseId: w1.id,
            toWarehouseId: w1.id,
            lines: [{ itemId: cab, fromLocationId: w1.main, quantity: '1' }],
          },
          randomUUID(),
        )
        .then((draft) =>
          failure(
            service.dispatch(
              draft.id,
              { dispatchedOn: today(), expectedVersion: draft.version },
              randomUUID(),
            ),
          ),
        ),
    ).toMatchObject({ status: 422, message: 'Choose a to location for every line.' });
  });
});

describe('edits and cancels a draft only', () => {
  it('edits and cancels a draft only', async () => {
    const cab = await newItem();
    await postStock(cab, '8', '800.00', place(w1.id, w1.main));
    const draft = await createTransfer({ itemId: cab, quantity: '1' });
    const edited = await service.update(
      draft.id,
      { note: 'Site move', expectedVersion: 1 },
      randomUUID(),
    );
    expect(edited.version).toBe(2);
    expect(
      await failure(service.update(draft.id, { note: 'stale', expectedVersion: 1 }, randomUUID())),
    ).toMatchObject({ status: 409, code: 'conflict' });
    const changed = await service.update(
      draft.id,
      {
        expectedVersion: edited.version,
        lines: [{ itemId: cab, fromLocationId: w1.main, toLocationId: w2.main, quantity: '2' }],
      },
      randomUUID(),
    );
    expect(changed.lines).toHaveLength(1);
    expect(changed.lines[0]?.lineNo).toBe(1);
    const cancelled = await service.cancel(
      draft.id,
      { expectedVersion: changed.version },
      randomUUID(),
    );
    expect(cancelled.status).toBe('cancelled');
    expect(await transferAuditActions(draft.id)).toContain('inventory.transfer.cancelled');
    expect(
      await failure(
        service.dispatch(
          draft.id,
          { dispatchedOn: today(), expectedVersion: cancelled.version },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409 });

    const dispatched = await createTransfer({ itemId: cab, quantity: '1' });
    const inTransit = await service.dispatch(
      dispatched.id,
      { dispatchedOn: today(), expectedVersion: 1 },
      randomUUID(),
    );
    expect(
      await failure(
        service.cancel(inTransit.id, { expectedVersion: inTransit.version }, randomUUID()),
      ),
    ).toMatchObject({ status: 409 });
    const oneStep = await createTransfer({
      itemId: cab,
      fromWarehouseId: w1.id,
      toWarehouseId: w1.id,
      toLocationId: w1.shelf,
      quantity: '1',
    });
    const received = await service.dispatch(
      oneStep.id,
      { dispatchedOn: today(), expectedVersion: 1 },
      randomUUID(),
    );
    expect(
      await failure(
        service.cancel(received.id, { expectedVersion: received.version }, randomUUID()),
      ),
    ).toMatchObject({ status: 409 });
  });
});

describe('serial units keep their status and change place', () => {
  it('serial units keep their status and change place', async () => {
    const lap = await newItem('serial');
    const serialPrefix = `SN-${randomUUID().slice(0, 8)}`;
    await postStock(lap, '2', '200.00', place(w1.id, w1.main), [
      { serialNo: `${serialPrefix}-1`, costNpr: '100.00' },
      { serialNo: `${serialPrefix}-2`, costNpr: '100.00' },
    ]);
    const serialRows = await run((tx) =>
      tx
        .select({ id: stockSerials.id, serialNo: stockSerials.serialNo })
        .from(stockSerials)
        .where(sql`${stockSerials.itemId} = ${lap}`),
    );
    const first = serialRows.find((row) => row.serialNo.endsWith('-1'))!;
    const second = serialRows.find((row) => row.serialNo.endsWith('-2'))!;
    const transfer = await createTransfer({ itemId: lap, quantity: '1', serialIds: [first.id] });
    const dispatched = await service.dispatch(
      transfer.id,
      { dispatchedOn: today(), expectedVersion: 1 },
      randomUUID(),
    );
    let currentSerial = (
      await run((tx) =>
        tx
          .select()
          .from(stockSerials)
          .where(sql`${stockSerials.id} = ${first.id}`),
      )
    )[0]!;
    expect(currentSerial).toMatchObject({
      status: 'in_stock',
      warehouseId: w2.id,
      locationId: w2.transit,
    });
    const received = await service.receive(
      transfer.id,
      {
        receivedOn: today(),
        expectedVersion: dispatched.version,
        lines: [{ lineId: dispatched.lines[0]!.id, toLocationId: w2.main }],
      },
      randomUUID(),
    );
    currentSerial = (
      await run((tx) =>
        tx
          .select()
          .from(stockSerials)
          .where(sql`${stockSerials.id} = ${first.id}`),
      )
    )[0]!;
    expect(currentSerial).toMatchObject({
      status: 'in_stock',
      warehouseId: w2.id,
      locationId: w2.main,
    });
    const events = await run((tx) =>
      tx
        .select({ fromStatus: stockSerialEvents.fromStatus, toStatus: stockSerialEvents.toStatus })
        .from(stockSerialEvents)
        .where(
          sql`${stockSerialEvents.serialId} = ${first.id} and ${stockSerialEvents.documentType} = 'stock_transfer' and ${stockSerialEvents.documentId} = ${transfer.id}`,
        ),
    );
    expect(events).toEqual([
      { fromStatus: 'in_stock', toStatus: 'in_stock' },
      { fromStatus: 'in_stock', toStatus: 'in_stock' },
    ]);
    expect(received.status).toBe('received');

    const stale = await createTransfer({ itemId: lap, quantity: '1', serialIds: [first.id] });
    expect(
      await failure(
        service.dispatch(stale.id, { dispatchedOn: today(), expectedVersion: 1 }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'serial_not_available' });
    const missingSerial = await createTransfer({ itemId: lap, quantity: '1' });
    expect(
      await failure(
        service.dispatch(
          missingSerial.id,
          { dispatchedOn: today(), expectedVersion: 1 },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'serials_required' });
    const toQuarantine = await createTransfer({
      itemId: lap,
      fromWarehouseId: w1.id,
      toWarehouseId: w1.id,
      toLocationId: w1.quarantine,
      quantity: '1',
      serialIds: [second.id],
    });
    await service.dispatch(
      toQuarantine.id,
      { dispatchedOn: today(), expectedVersion: 1 },
      randomUUID(),
    );
    const quarantined = (
      await run((tx) =>
        tx
          .select()
          .from(stockSerials)
          .where(sql`${stockSerials.id} = ${second.id}`),
      )
    )[0]!;
    expect(quarantined).toMatchObject({ status: 'quarantine', locationId: w1.quarantine });

    const cem = await newItem('batch');
    const batchId = await run((tx) =>
      ledger.ensureBatch(tx, scopeA, cem, {
        batchNo: `LOT-${randomUUID().slice(0, 8)}`,
        expiryOn: null,
        manufacturedOn: null,
        vendorId: null,
      }),
    );
    await postStock(cem, '2', '200.00', place(w1.id, w1.main, batchId));
    const noBatch = await createTransfer({ itemId: cem, quantity: '1' });
    expect(
      await failure(
        service.dispatch(noBatch.id, { dispatchedOn: today(), expectedVersion: 1 }, randomUUID()),
      ),
    ).toMatchObject({ status: 422, code: 'batch_required' });
  });
});

describe('lists, filters and hides other entities', () => {
  it('lists, filters and hides other entities', async () => {
    const cab = await newItem();
    const testW1 = await createWarehouse(scopeA, `L1-${randomUUID().slice(0, 4)}`);
    const testW2 = await createWarehouse(scopeA, `L2-${randomUUID().slice(0, 4)}`);
    const draft = await service.create(
      {
        fromWarehouseId: testW1.id,
        toWarehouseId: testW2.id,
        lines: [{ itemId: cab, fromLocationId: testW1.main, quantity: '1' }],
      },
      randomUUID(),
    );
    const receivedDraft = await service.create(
      {
        fromWarehouseId: testW1.id,
        toWarehouseId: testW1.id,
        lines: [
          { itemId: cab, fromLocationId: testW1.main, toLocationId: testW1.shelf, quantity: '1' },
        ],
      },
      randomUUID(),
    );
    await postStock(cab, '1', '100.00', place(testW1.id, testW1.main));
    await service.dispatch(
      receivedDraft.id,
      { dispatchedOn: today(), expectedVersion: 1 },
      randomUUID(),
    );
    const cancelled = await service.create(
      {
        fromWarehouseId: testW1.id,
        toWarehouseId: testW1.id,
        lines: [
          {
            itemId: cab,
            fromLocationId: testW1.main,
            toLocationId: testW1.quarantine,
            quantity: '1',
          },
        ],
      },
      randomUUID(),
    );
    await service.cancel(cancelled.id, { expectedVersion: 1 }, randomUUID());
    const drafts = await service.list({
      status: ['draft'],
      warehouseId: [testW2.id],
      limit: 25,
      offset: 0,
    });
    expect(drafts.total).toBe(1);
    const byWarehouse = await service.list({ warehouseId: [testW2.id], limit: 25, offset: 0 });
    expect(byWarehouse.rows.map((row) => row.id)).toContain(draft.id);
    expect(
      (
        await service.list({
          q: (await service.get(draft.id)).toWarehouseCode,
          limit: 25,
          offset: 0,
        })
      ).rows.map((row) => row.id),
    ).toEqual([draft.id]);
    expect((await service.get(draft.id)).lines).toHaveLength(1);
    current.scope = scopeB;
    expect(await failure(service.get(draft.id))).toMatchObject({
      status: 404,
      message: 'Transfer not found',
    });
    current.scope = scopeA;
  });
});

describe('races and rollback', () => {
  it('races and rolls back a failed multi-line dispatch', async () => {
    const cab = await newItem();
    await postStock(cab, '1', '100.00', place(w1.id, w1.main));
    const first = await createTransfer({ itemId: cab, quantity: '1' });
    const second = await createTransfer({ itemId: cab, quantity: '1' });
    const race = await Promise.allSettled([
      service.dispatch(first.id, { dispatchedOn: today(), expectedVersion: 1 }, randomUUID()),
      service.dispatch(second.id, { dispatchedOn: today(), expectedVersion: 1 }, randomUUID()),
    ]);
    expect(race.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = race.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (!rejected || !(rejected.reason instanceof Error)) {
      throw new Error('Expected one stock transfer dispatch to fail with an error');
    }
    expect(await failure(Promise.reject(rejected.reason))).toMatchObject({
      status: 409,
      code: 'stock_insufficient',
    });

    const sameCab = await newItem();
    await postStock(sameCab, '1', '100.00', place(w1.id, w1.main));
    const same = await createTransfer({ itemId: sameCab, quantity: '1' });
    const sameRace = await Promise.allSettled([
      service.dispatch(same.id, { dispatchedOn: today(), expectedVersion: 1 }, randomUUID()),
      service.dispatch(same.id, { dispatchedOn: today(), expectedVersion: 1 }, randomUUID()),
    ]);
    expect(sameRace.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const sameRejected = sameRace.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (!sameRejected || !(sameRejected.reason instanceof Error)) {
      throw new Error('Expected one concurrent dispatch to fail with an error');
    }
    expect(await failure(Promise.reject(sameRejected.reason))).toMatchObject({ status: 409 });

    const rollbackCab = await newItem();
    await postStock(rollbackCab, '1', '100.00', place(w1.id, w1.main));
    const lap = await newItem('serial');
    const invalid = await service.create(
      {
        fromWarehouseId: w1.id,
        toWarehouseId: w2.id,
        lines: [
          { itemId: rollbackCab, fromLocationId: w1.main, quantity: '1' },
          { itemId: lap, fromLocationId: w1.main, quantity: '1' },
        ],
      },
      randomUUID(),
    );
    expect(
      await failure(
        service.dispatch(invalid.id, { dispatchedOn: today(), expectedVersion: 1 }, randomUUID()),
      ),
    ).toMatchObject({ status: 422, code: 'serials_required' });
    expect(await movements(invalid.id)).toHaveLength(0);
    expect((await service.get(invalid.id)).status).toBe('draft');
    expect((await service.get(invalid.id)).number).toBeNull();
  });

  it('creates a draft and checks warehouses, locations and items', async () => {
    const w3 = await createWarehouse(scopeA, 'W3', false, true);
    const foreignWarehouse = await createWarehouse(scopeB, 'WB');
    const cab = await newItem('none', 'stock');
    const svc = await newItem('none', 'service');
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
      expect(await failure(service.create(input, randomUUID()))).toMatchObject({
        status: 422,
        message,
      });
    };
    await rejected(
      { ...body, lines: [{ ...body.lines[0]!, fromLocationId: w2.main }] },
      `Choose a from location in ${w1.code}.`,
    );
    await rejected(
      { ...body, lines: [{ ...body.lines[0]!, fromLocationId: w1.transit }] },
      `Choose a from location in ${w1.code}.`,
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
      `Choose a to location in ${w2.code}.`,
    );
    await rejected(
      { ...body, lines: [{ ...body.lines[0]!, toLocationId: w1.main }] },
      'A line cannot move stock to the place it is already in.',
    );
    await rejected({ ...body, fromWarehouseId: w3.id }, 'This warehouse is retired.');
    expect(
      await failure(
        service.create({ ...body, lines: [{ ...body.lines[0]!, itemId: svc }] }, randomUUID()),
      ),
    ).toMatchObject({ status: 422, code: 'item_not_stock' });
    expect(
      await failure(
        service.create(
          { ...body, lines: [{ ...body.lines[0]!, fromLocationId: foreignWarehouse.main }] },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 404, message: 'Location not found' });
  });
});
