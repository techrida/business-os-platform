// Integration test of StockLedgerService on a real Postgres (P7 unit S22): moving average, every movement type,
// idempotent repeats, refusals, the race for the last unit, lock order, moves, reservations, revaluation, batch and
// serial tracking and entity scoping. Real: migrations, bos_app queries, the balance and cost triggers. Faked: the
// serial register (S00's default adapter, which refuses every call).
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/stock-ledger.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Dec } from '@bos/money-rules';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../platform/db/db.module';
import {
  type Actor,
  type DbTransaction,
  systemActor,
  type TxScope,
  withTx,
} from '../../../platform/db/tx';
import { kathmanduDay } from '../../quotations/reference/reference.types';
import { NoopSerialRegisterAdapter } from '../ports/noop-serial-register.adapter';
import { StockLedgerService } from './stock-ledger.service';
import type { StockDocumentRef, StockInLine, StockOutLine, StockPlace } from './stock-ledger.types';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;
let userId = '';
let unitId = '';
let categoryId = '';
const service = new StockLedgerService(new NoopSerialRegisterAdapter());
const places: Record<
  'main' | 'quarantine' | 'transit' | 'shelf' | 'otherWarehouse' | 'entityB',
  StockPlace
> = {
  main: { warehouseId: '', locationId: '', batchId: null },
  quarantine: { warehouseId: '', locationId: '', batchId: null },
  transit: { warehouseId: '', locationId: '', batchId: null },
  shelf: { warehouseId: '', locationId: '', batchId: null },
  otherWarehouse: { warehouseId: '', locationId: '', batchId: null },
  entityB: { warehouseId: '', locationId: '', batchId: null },
};

const userActor = (): Actor => ({
  kind: 'user',
  id: userId,
  correlationId: `test-${randomUUID()}`,
});
const run = <T>(fn: (tx: DbTransaction) => Promise<T>, scope: TxScope = scopeA): Promise<T> =>
  withTx(db, scope, userActor(), fn);
const today = () => kathmanduDay(new Date());
const doc = (
  sourceType: StockDocumentRef['sourceType'] = 'stock_adjustment',
): StockDocumentRef => ({
  sourceType,
  sourceId: randomUUID(),
  occurredOn: today(),
});

/** Status, code and message of an HTTP error; the message of any other error. */
async function failure(
  promise: Promise<unknown>,
): Promise<{ status?: number; code?: string | undefined; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: string; message?: string };
      return { status: error.getStatus(), code: body.code, message: body.message ?? '' };
    }
    return { message: error instanceof Error ? error.message : String(error) };
  }
  throw new Error('expected a failure');
}

async function insertId(scope: TxScope, query: ReturnType<typeof sql>): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    return result.rows[0]?.id ?? '';
  });
}

/** A new item of tenant A (stock items get the category). */
function newItem(
  tracking: 'none' | 'serial' | 'batch' = 'none',
  itemType: 'stock' | 'service' = 'stock',
): Promise<string> {
  const code = `I-${randomUUID().slice(0, 8)}`;
  return insertId(
    scopeA,
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scopeA.tenantId}, ${code}, ${code}, ${itemType}, ${tracking}, ${unitId},
                ${itemType === 'stock' ? categoryId : null}) RETURNING id`,
  );
}

async function newPlace(scope: TxScope, warehouseCode: string, locations: [string, string][]) {
  const warehouseId = await insertId(
    scope,
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseCode}, ${warehouseCode}, false)
        RETURNING id`,
  );
  const out: StockPlace[] = [];
  for (const [code, kind] of locations) {
    const locationId = await insertId(
      scope,
      sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseId}, ${code}, ${code}, ${kind})
          RETURNING id`,
    );
    out.push({ warehouseId, locationId, batchId: null });
  }
  return out;
}

/** Receives `quantity` units worth `valueNpr` at `place` in its own transaction. */
function receive(
  itemId: string,
  quantity: string,
  valueNpr: string,
  place: StockPlace = places.main,
) {
  return run((tx) =>
    service.postIn(tx, scopeA, userActor(), doc('receipt'), [
      { sourceLineId: randomUUID(), movementType: 'receipt', itemId, place, quantity, valueNpr },
    ]),
  );
}

function issue(
  itemId: string,
  quantity: string,
  place: StockPlace = places.main,
  d = doc('stock_issue'),
) {
  return run((tx) =>
    service.postOut(tx, scopeA, userActor(), d, [
      { sourceLineId: randomUUID(), movementType: 'issue', itemId, place, quantity },
    ]),
  );
}

function coverage(itemId: string) {
  return run(async (tx) => (await service.coverage(tx, scopeA, [itemId]))[0]);
}

async function balance(itemId: string, place: StockPlace) {
  return run(async (tx) => {
    const { rows } = await tx.execute<{ quantity: string; reserved: string }>(
      sql`SELECT quantity, reserved FROM app.stock_balances
          WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId}
            AND item_id = ${itemId} AND location_id = ${place.locationId}
            AND batch_id IS NOT DISTINCT FROM ${place.batchId}`,
    );
    return rows[0];
  });
}

async function movementCount(where: ReturnType<typeof sql>): Promise<number> {
  return run(async (tx) => {
    const { rows } = await tx.execute<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM app.stock_movements WHERE tenant_id = ${scopeA.tenantId} AND ${where}`,
    );
    return Number(rows[0]?.n ?? 0);
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  ({ userId } = await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId }));
  const entityB = randomUUID();
  await withTx(
    db,
    { tenantId: tenant.tenantId, organizationId: entityB },
    systemActor('test'),
    async (tx) =>
      tx.execute(
        sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${entityB}, ${tenant.tenantId}, ${entityB}, 'B', ${`B-${entityB}`}, 'B', false)`,
      ),
  );
  scopeB = { tenantId: tenant.tenantId, organizationId: entityB };
  unitId = await insertId(
    scopeA,
    sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scopeA.tenantId}, 'pcs') RETURNING id`,
  );
  categoryId = await insertId(
    scopeA,
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scopeA.tenantId}, 'HW', 'Hardware') RETURNING id`,
  );
  const [main, quarantine, transit, shelf] = await newPlace(scopeA, 'WH', [
    ['MAIN', 'storage'],
    ['QUARANTINE', 'quarantine'],
    ['TRANSIT', 'transit'],
    ['SHELF', 'storage'],
  ]);
  const [other] = await newPlace(scopeA, 'WH2', [['OTHER', 'storage']]);
  const [inB] = await newPlace(scopeB, 'WB', [['MAIN', 'storage']]);
  Object.assign(places, { main, quarantine, transit, shelf, otherWarehouse: other, entityB: inB });
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('moving average', () => {
  it('posts a receipt and a delivery at the moving average', async () => {
    const item = await newItem();
    await receive(item, '10', '1000.00');
    await receive(item, '5', '650.00');
    const [delivery] = await run((tx) =>
      service.postOut(tx, scopeA, userActor(), doc('delivery_order'), [
        {
          sourceLineId: randomUUID(),
          movementType: 'delivery',
          itemId: item,
          place: places.main,
          quantity: '4',
        },
      ]),
    );
    expect(delivery).toMatchObject({ valueNpr: '-440.00', quantity: '-4.0000', categoryId });
    expect(await coverage(item)).toEqual({
      itemId: item,
      onHand: '11.0000',
      poolValueNpr: '1210.00',
    });
  });
});

describe('every movement type', () => {
  it('posts every movement type with the right sign and value', async () => {
    const item = await newItem();
    const inLine = (
      movementType: StockInLine['movementType'],
      quantity: string,
      valueNpr: string,
    ): StockInLine => ({
      sourceLineId: randomUUID(),
      movementType,
      itemId: item,
      place: places.main,
      quantity,
      valueNpr,
    });
    const outLine = (
      movementType: StockOutLine['movementType'],
      quantity: string,
      extra: Partial<StockOutLine> = {},
    ): StockOutLine => ({
      sourceLineId: randomUUID(),
      movementType,
      itemId: item,
      place: places.main,
      quantity,
      ...extra,
    });
    const posted = await run(async (tx) => {
      const a = userActor();
      const [receipt] = await service.postIn(tx, scopeA, a, doc('receipt'), [
        inLine('receipt', '10', '1000.00'),
      ]);
      if (!receipt) throw new Error('no receipt');
      return [
        receipt,
        ...(await service.postOut(tx, scopeA, a, doc('receipt'), [
          outLine('receipt_reversal', '1', {
            exactValueNpr: '100.00',
            reversesMovementId: receipt.movementId,
          }),
        ])),
        ...(await service.postIn(tx, scopeA, a, doc('stock_return'), [
          inLine('customer_return', '1', '100.00'),
        ])),
        ...(await service.postOut(tx, scopeA, a, doc('stock_return'), [
          outLine('vendor_return', '1', { exactValueNpr: '100.00' }),
        ])),
        ...(await service.postOut(tx, scopeA, a, doc('stock_issue'), [outLine('issue', '2')])),
        ...(await service.postIn(tx, scopeA, a, doc('stock_issue'), [
          inLine('issue_reversal', '1', '100.00'),
        ])),
        ...(await service.postIn(tx, scopeA, a, doc('stock_adjustment'), [
          inLine('adjustment_in', '2', '200.00'),
        ])),
        ...(await service.postOut(tx, scopeA, a, doc('stock_adjustment'), [
          outLine('adjustment_out', '1'),
        ])),
        ...(await service.move(tx, scopeA, a, doc('stock_transfer'), [
          {
            sourceLineId: randomUUID(),
            itemId: item,
            from: places.main,
            to: places.shelf,
            quantity: '3',
          },
        ])),
        ...(await service.revalue(tx, scopeA, a, doc('vendor_bill'), [
          { sourceLineId: randomUUID(), itemId: item, deltaNpr: '10.00' },
        ])),
      ];
    });
    const sign = (v: string) => Math.sign(Number(v));
    const IN = ['receipt', 'customer_return', 'issue_reversal', 'transfer_in', 'adjustment_in'];
    const OUT = [
      'receipt_reversal',
      'delivery',
      'vendor_return',
      'issue',
      'transfer_out',
      'adjustment_out',
    ];
    expect(posted.map((p) => p.movementType)).toEqual([
      'receipt',
      'receipt_reversal',
      'customer_return',
      'vendor_return',
      'issue',
      'issue_reversal',
      'adjustment_in',
      'adjustment_out',
      'transfer_out',
      'transfer_in',
      'revaluation',
    ]);
    for (const p of posted) {
      if (IN.includes(p.movementType)) expect(sign(p.quantity), p.movementType).toBe(1);
      else if (OUT.includes(p.movementType)) expect(sign(p.quantity), p.movementType).toBe(-1);
      else expect(sign(p.quantity), p.movementType).toBe(0);
      if (p.movementType.startsWith('transfer_')) expect(p.valueNpr).toBe('0.00');
      else if (p.movementType !== 'revaluation')
        expect([0, sign(p.quantity)]).toContain(sign(p.valueNpr));
    }
    const sum = (key: 'quantity' | 'valueNpr', digits: number) =>
      posted.reduce((t, p) => t.plus(p[key]), new Dec(0)).toFixed(digits);
    expect(await coverage(item)).toEqual({
      itemId: item,
      onHand: sum('quantity', 4),
      poolValueNpr: sum('valueNpr', 2),
    });
  });
});

describe('emptying the pool', () => {
  it('takes the whole pool when the last unit leaves', async () => {
    const item = await newItem();
    await receive(item, '3', '100.00');
    const values: string[] = [];
    for (let n = 0; n < 3; n += 1) values.push((await issue(item, '1'))[0]!.valueNpr);
    expect(values).toEqual(['-33.33', '-33.34', '-33.33']);
    expect(await coverage(item)).toMatchObject({ onHand: '0.0000', poolValueNpr: '0.00' });
  });
});

describe('repost', () => {
  it('a repeated post inserts nothing and returns the stored rows', async () => {
    const item = await newItem();
    await receive(item, '5', '500.00');
    const d = doc('delivery_order');
    const line = {
      sourceLineId: randomUUID(),
      movementType: 'delivery' as const,
      itemId: item,
      place: places.main,
      quantity: '4',
    };
    const [first] = await run((tx) => service.postOut(tx, scopeA, userActor(), d, [line]));
    const [second] = await run((tx) => service.postOut(tx, scopeA, userActor(), d, [line]));
    expect(second?.movementId).toBe(first?.movementId);
    expect(second).toMatchObject({ quantity: '-4.0000', valueNpr: '-400.00', serials: [] });
    expect(await movementCount(sql`source_line_id = ${line.sourceLineId}`)).toBe(1);
  });
});

describe('refusals', () => {
  it('refuses a date after today, a non-stock item and an unknown item', async () => {
    const item = await newItem();
    const service_ = await newItem('none', 'service');
    const tomorrow = kathmanduDay(new Date(Date.now() + 24 * 3600 * 1000));
    const d = { ...doc('receipt'), occurredOn: tomorrow };
    const post = (itemId: string, ref = doc('receipt')) =>
      run((tx) =>
        service.postIn(tx, scopeA, userActor(), ref, [
          {
            sourceLineId: randomUUID(),
            movementType: 'receipt',
            itemId,
            place: places.main,
            quantity: '1',
            valueNpr: '1.00',
          },
        ]),
      );
    expect(await failure(post(item, d))).toMatchObject({
      status: 422,
      code: 'stock_date_in_future',
    });
    expect(await failure(post(service_))).toMatchObject({ status: 422, code: 'item_not_stock' });
    expect(await failure(post(randomUUID()))).toMatchObject({
      status: 404,
      message: 'Item not found',
    });
    expect(await movementCount(sql`item_id IN (${item}, ${service_})`)).toBe(0);
  });
});

describe('available stock', () => {
  it('refuses more than the available stock', async () => {
    const item = await newItem();
    await receive(item, '5', '500.00');
    await run((tx) =>
      service.reserve(
        tx,
        scopeA,
        userActor(),
        { sourceType: 'delivery_order', sourceId: randomUUID() },
        [{ sourceLineId: randomUUID(), itemId: item, place: places.main, quantity: '2' }],
      ),
    );
    const refused = await failure(issue(item, '4'));
    expect(refused).toMatchObject({ status: 409, code: 'stock_insufficient' });
    expect(refused.message).toContain('3 available');
  });
});

describe('race', () => {
  it('two issues for the last unit: one passes, one gets 409', async () => {
    const item = await newItem();
    await receive(item, '1', '100.00');
    const results = await Promise.allSettled([issue(item, '1'), issue(item, '1')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    const reason: unknown = rejected?.reason;
    const error = reason instanceof Error ? reason : new Error(String(reason));
    expect(await failure(Promise.reject(error))).toMatchObject({
      code: 'stock_insufficient',
    });
    expect((await balance(item, places.main))?.quantity).toBe('0.0000');
  });
});

describe('lock order', () => {
  it('opposite line orders do not deadlock', async () => {
    const a = await newItem();
    const b = await newItem();
    await receive(a, '10', '100.00', places.main);
    await receive(b, '10', '100.00', places.shelf);
    const lineA = () => ({
      sourceLineId: randomUUID(),
      movementType: 'issue' as const,
      itemId: a,
      place: places.main,
      quantity: '1',
    });
    const lineB = () => ({
      sourceLineId: randomUUID(),
      movementType: 'issue' as const,
      itemId: b,
      place: places.shelf,
      quantity: '1',
    });
    // 'lazy': the tenant audit lock waits for the first audited write, so the two calls reach the stock locks
    // together; with the default it would serialize them and hide a wrong lock order.
    const lazy = (lines: StockOutLine[]) =>
      withTx(
        db,
        scopeA,
        userActor(),
        (tx) => service.postOut(tx, scopeA, userActor(), doc('stock_issue'), lines),
        { audit: 'lazy' },
      );
    for (let round = 0; round < 4; round += 1) {
      const results = await Promise.allSettled([
        lazy([lineA(), lineB()]),
        lazy([lineB(), lineA()]),
      ]);
      expect(results.map((r) => (r.status === 'rejected' ? String(r.reason) : 'ok'))).toEqual([
        'ok',
        'ok',
      ]);
    }
  });
});

describe('move', () => {
  it('a move keeps the value and moves the availability', async () => {
    const item = await newItem();
    await receive(item, '4', '400.00');
    const before = await coverage(item);
    const rows = await run((tx) =>
      service.move(tx, scopeA, userActor(), doc('stock_transfer'), [
        {
          sourceLineId: randomUUID(),
          itemId: item,
          from: places.main,
          to: places.shelf,
          quantity: '3',
        },
      ]),
    );
    expect(rows.map((r) => [r.movementType, r.quantity, r.valueNpr])).toEqual([
      ['transfer_out', '-3.0000', '0.00'],
      ['transfer_in', '3.0000', '0.00'],
    ]);
    expect((await balance(item, places.shelf))?.quantity).toBe('3.0000');
    expect(await coverage(item)).toEqual(before);
    expect(await failure(issue(item, '2'))).toMatchObject({
      status: 409,
      code: 'stock_insufficient',
    });
  });
});

describe('reservations', () => {
  it('reserve lowers availability, release frees it, and a dispatch from the reservation releases it', async () => {
    const item = await newItem();
    await receive(item, '5', '500.00');
    const source = { sourceType: 'delivery_order' as const, sourceId: randomUUID() };
    const L1 = randomUUID();
    const reserve = (quantity: string) =>
      run((tx) =>
        service.reserve(tx, scopeA, userActor(), source, [
          { sourceLineId: L1, itemId: item, place: places.main, quantity },
        ]),
      );
    const openRows = () =>
      run(async (tx) => {
        const { rows } = await tx.execute<{ n: string }>(
          sql`SELECT count(*)::text AS n FROM app.stock_reservations
              WHERE source_line_id = ${L1} AND released_at IS NULL`,
        );
        return Number(rows[0]?.n);
      });
    await reserve('3');
    expect(await failure(issue(item, '3'))).toMatchObject({
      status: 409,
      code: 'stock_insufficient',
    });
    await reserve('3');
    expect(await openRows()).toBe(1);
    expect(await failure(reserve('2'))).toMatchObject({ status: 409, code: 'conflict' });
    await run((tx) => service.release(tx, scopeA, userActor(), source, [{ sourceLineId: L1 }]));
    expect((await balance(item, places.main))?.reserved).toBe('0.0000');
    await reserve('3');
    await run((tx) =>
      service.postOut(
        tx,
        scopeA,
        userActor(),
        { ...doc('delivery_order'), sourceId: source.sourceId },
        [
          {
            sourceLineId: L1,
            movementType: 'delivery',
            itemId: item,
            place: places.main,
            quantity: '3',
            fromReservation: true,
          },
        ],
      ),
    );
    expect(await openRows()).toBe(0);
    expect(await balance(item, places.main)).toEqual({ quantity: '2.0000', reserved: '0.0000' });
  });
});

describe('revaluation', () => {
  it('revalues the pool and skips a zero delta', async () => {
    const item = await newItem();
    await receive(item, '6', '600.00');
    const rows = await run((tx) =>
      service.revalue(tx, scopeA, userActor(), doc('vendor_bill'), [
        { sourceLineId: randomUUID(), itemId: item, deltaNpr: '12.00' },
        { sourceLineId: randomUUID(), itemId: item, deltaNpr: '0.00' },
      ]),
    );
    expect(rows.map((r) => [r.movementType, r.quantity, r.valueNpr])).toEqual([
      ['revaluation', '0.0000', '12.00'],
    ]);
    expect(
      await movementCount(
        sql`item_id = ${item} AND movement_type = 'revaluation' AND location_id IS NULL`,
      ),
    ).toBe(1);
    expect(await coverage(item)).toMatchObject({ onHand: '6.0000', poolValueNpr: '612.00' });
  });
});

describe('tracking', () => {
  it('checks batch and serial tracking', async () => {
    const batchItem = await newItem('batch');
    expect(await failure(receive(batchItem, '1', '10.00'))).toMatchObject({
      status: 422,
      code: 'batch_required',
    });
    const input = { batchNo: 'B-1', expiryOn: null, manufacturedOn: null, vendorId: null };
    const batchId = await run((tx) => service.ensureBatch(tx, scopeA, batchItem, input));
    expect(
      await run((tx) => service.ensureBatch(tx, scopeA, batchItem, { ...input, batchNo: ' B-1 ' })),
    ).toBe(batchId);
    const batchPlace = { ...places.main, batchId };
    await receive(batchItem, '2', '20.00', batchPlace);
    expect((await balance(batchItem, batchPlace))?.quantity).toBe('2.0000');

    const serialItem = await newItem('serial');
    expect(await failure(receive(serialItem, '1', '10.00'))).toMatchObject({
      status: 422,
      code: 'serials_required',
    });
    const withSerials = run((tx) =>
      service.postIn(tx, scopeA, userActor(), doc('receipt'), [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId: serialItem,
          place: places.main,
          quantity: '2',
          valueNpr: '20.00',
          newSerials: [
            { serialNo: 'S-1', costNpr: '10.00' },
            { serialNo: 'S-2', costNpr: '10.00' },
          ],
        },
      ]),
    );
    expect(await failure(withSerials)).toMatchObject({ status: 409, code: 'serial_not_available' });
    expect(await movementCount(sql`item_id = ${serialItem}`)).toBe(0);
  });
});

describe('actor', () => {
  it('a system actor cannot post', async () => {
    const item = await newItem();
    const posted = withTx(db, scopeA, systemActor('test'), (tx) =>
      service.postIn(tx, scopeA, systemActor('test'), doc('receipt'), [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId: item,
          place: places.main,
          quantity: '1',
          valueNpr: '1.00',
        },
      ]),
    );
    expect(await failure(posted)).toEqual({
      message: 'stock ledger: a stock movement needs a user actor',
    });
  });
});

describe('scope', () => {
  it('a location of another warehouse or entity is not found', async () => {
    const item = await newItem();
    const wrongWarehouse = { ...places.otherWarehouse, warehouseId: places.main.warehouseId };
    expect(await failure(receive(item, '1', '1.00', wrongWarehouse))).toMatchObject({
      status: 404,
      message: 'Location not found',
    });
    expect(await failure(receive(item, '1', '1.00', places.entityB))).toMatchObject({
      status: 404,
      message: 'Location not found',
    });
  });
});

describe('whole stock moves', () => {
  it("moves an item's whole stock, also onward in the same call, and keeps its pool", async () => {
    const item = await newItem();
    await receive(item, '1', '100.00');
    const before = await coverage(item);
    await run((tx) =>
      service.move(tx, scopeA, userActor(), doc('stock_transfer'), [
        {
          sourceLineId: randomUUID(),
          itemId: item,
          from: places.main,
          to: places.shelf,
          quantity: '1',
        },
        {
          sourceLineId: randomUUID(),
          itemId: item,
          from: places.shelf,
          to: places.quarantine,
          quantity: '1',
        },
      ]),
    );
    expect((await balance(item, places.main))?.quantity).toBe('0.0000');
    expect((await balance(item, places.shelf))?.quantity).toBe('0.0000');
    expect((await balance(item, places.quarantine))?.quantity).toBe('1.0000');
    expect(await coverage(item)).toEqual(before);
  });
});

describe('repeated lines and serial allocation', () => {
  it('refuses a line or serial listed twice and a revaluation not split over serial units', async () => {
    const item = await newItem();
    const serial = await newItem('serial');
    const line = {
      sourceLineId: randomUUID(),
      movementType: 'receipt' as const,
      itemId: item,
      place: places.main,
      quantity: '1',
      valueNpr: '10.00',
    };
    expect(
      await failure(
        run((tx) => service.postIn(tx, scopeA, userActor(), doc('receipt'), [line, line])),
      ),
    ).toMatchObject({ message: 'stock ledger: a movement line is listed twice' });
    const unit = randomUUID();
    expect(
      await failure(
        run((tx) =>
          service.postOut(tx, scopeA, userActor(), doc('stock_issue'), [
            {
              sourceLineId: randomUUID(),
              movementType: 'issue',
              itemId: serial,
              place: places.main,
              quantity: '2',
              serialIds: [unit, unit],
            },
          ]),
        ),
      ),
    ).toMatchObject({ message: 'stock ledger: a serial unit is listed twice' });
    const revalue = (itemId: string, serialDeltas?: { serialId: string; deltaNpr: string }[]) =>
      failure(
        run((tx) =>
          service.revalue(tx, scopeA, userActor(), doc('vendor_bill'), [
            {
              sourceLineId: randomUUID(),
              itemId,
              deltaNpr: '10.00',
              ...(serialDeltas ? { serialDeltas } : {}),
            },
          ]),
        ),
      );
    expect(await revalue(serial)).toMatchObject({
      message: 'stock ledger: a serial item is revalued unit by unit',
    });
    expect(await revalue(item, [{ serialId: unit, deltaNpr: '10.00' }])).toMatchObject({
      message: 'stock ledger: only a serial item takes serial deltas',
    });
  });
});

describe('retired places', () => {
  it('refuses new stock at a retired location or a location of a retired warehouse', async () => {
    const item = await newItem();
    const [first, second] = await newPlace(scopeA, `WR-${randomUUID().slice(0, 4)}`, [
      ['R1', 'storage'],
      ['R2', 'storage'],
    ]);
    if (!first || !second) throw new Error('places not created');
    await receive(item, '2', '20.00', second);
    await run((tx) =>
      tx.execute(
        sql`UPDATE app.warehouse_locations SET status = 'retired'
            WHERE tenant_id = ${scopeA.tenantId} AND id = ${first.locationId}`,
      ),
    );
    const retired = { status: 409, code: 'invalid_transition' };
    expect(await failure(receive(item, '1', '10.00', first))).toMatchObject(retired);
    await run((tx) =>
      tx.execute(
        sql`UPDATE app.warehouses SET status = 'retired', retired_at = now()
            WHERE tenant_id = ${scopeA.tenantId} AND id = ${second.warehouseId}`,
      ),
    );
    expect(await failure(receive(item, '1', '10.00', second))).toMatchObject(retired);
    // Stock already there can still leave.
    expect(await issue(item, '2', second)).toHaveLength(1);
  });
});
