// Integration test of SerialRegisterService through StockLedgerService on a real Postgres (P7 unit S24): units
// enter at their own cost, live serial numbers stay unique per item, removed and returned units come back as the same
// record, a unit leaves at its own cost, the transition table holds, transfers, receipt to customer, the race for a
// new number, unit cost changes, and the per-item lock that keeps two commands from deadlocking.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/serials/serial-register.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  type Actor,
  type DbTransaction,
  systemActor,
  type TxScope,
  withTx,
} from '../../../../platform/db/tx';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../../quotations/drafting/quotation.fixture';
import { kathmanduDay } from '../../../quotations/reference/reference.types';
import { StockLedgerService } from '../stock-ledger.service';
import type { StockDocumentRef, StockPlace } from '../stock-ledger.types';
import { SerialRegisterService } from './serial-register.service';
import { serialItemLockKey } from './serial.rules';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let unitId = '';
let categoryId = '';
const register = new SerialRegisterService();
const ledger = new StockLedgerService(register);
const places: Record<'main' | 'shelf' | 'quarantine', StockPlace> = {
  main: { warehouseId: '', locationId: '', batchId: null },
  shelf: { warehouseId: '', locationId: '', batchId: null },
  quarantine: { warehouseId: '', locationId: '', batchId: null },
};

const userActor = (): Actor => ({
  kind: 'user',
  id: f.ownerUserId,
  correlationId: `test-${randomUUID()}`,
});
const run = <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(db, scopeA, userActor(), fn);
const doc = (sourceType: StockDocumentRef['sourceType']): StockDocumentRef => ({
  sourceType,
  sourceId: randomUUID(),
  occurredOn: kathmanduDay(new Date()),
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

async function insertId(query: ReturnType<typeof sql>): Promise<string> {
  return withTx(db, scopeA, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    return result.rows[0]?.id ?? '';
  });
}

/** A new serial-tracked stock item. */
function newSerialItem(): Promise<string> {
  const code = `LAP-${randomUUID().slice(0, 8)}`;
  return insertId(
    sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scopeA.tenantId}, ${code}, ${code}, 'stock', 'serial', ${unitId}, ${categoryId}) RETURNING id`,
  );
}

/** Receives new units (serial number, cost) of `itemId` at `place` on a new receipt document. */
async function receiveUnits(
  itemId: string,
  units: [string, string][],
  place: StockPlace = places.main,
): Promise<Map<string, string>> {
  const value = units.reduce((sum, [, cost]) => sum + Number(cost), 0).toFixed(2);
  const [posted] = await run((tx) =>
    ledger.postIn(tx, scopeA, userActor(), doc('receipt'), [
      {
        sourceLineId: randomUUID(),
        movementType: 'receipt',
        itemId,
        place,
        quantity: String(units.length),
        valueNpr: value,
        newSerials: units.map(([serialNo, costNpr]) => ({ serialNo, costNpr })),
      },
    ]),
  );
  return new Map((posted?.serials ?? []).map((s) => [s.serialNo, s.serialId]));
}

function postOut(
  itemId: string,
  movementType: 'receipt_reversal' | 'vendor_return' | 'issue',
  serialIds: string[],
  place: StockPlace = places.main,
  exactValueNpr?: string,
) {
  return run((tx) =>
    ledger.postOut(
      tx,
      scopeA,
      userActor(),
      doc(movementType === 'issue' ? 'stock_issue' : 'receipt'),
      [
        {
          sourceLineId: randomUUID(),
          movementType,
          itemId,
          place,
          quantity: String(serialIds.length),
          serialIds,
          ...(exactValueNpr === undefined ? {} : { exactValueNpr }),
        },
      ],
    ),
  );
}

function move(itemId: string, serialIds: string[], from: StockPlace, to: StockPlace) {
  return run((tx) =>
    ledger.move(tx, scopeA, userActor(), doc('stock_transfer'), [
      {
        sourceLineId: randomUUID(),
        itemId,
        from,
        to,
        quantity: String(serialIds.length),
        serialIds,
      },
    ]),
  );
}

type UnitRow = {
  id: string;
  serial_no: string;
  status: string;
  location_id: string | null;
  cost_npr: string;
  version: number;
  customer_party_id: string | null;
  sales_order_id: string | null;
  customer_warranty_until: string | null;
};

async function units(itemId: string): Promise<UnitRow[]> {
  return run(async (tx) => {
    const { rows } = await tx.execute<UnitRow>(
      sql`SELECT id, serial_no, status, location_id, cost_npr, version, customer_party_id, sales_order_id,
                 customer_warranty_until::text AS customer_warranty_until
          FROM app.stock_serials
          WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId} AND item_id = ${itemId}
          ORDER BY serial_no`,
    );
    return rows;
  });
}

async function unit(id: string): Promise<UnitRow> {
  return run(async (tx) => {
    const { rows } = await tx.execute<UnitRow>(
      sql`SELECT id, serial_no, status, location_id, cost_npr, version, customer_party_id, sales_order_id,
                 customer_warranty_until::text AS customer_warranty_until
          FROM app.stock_serials WHERE tenant_id = ${scopeA.tenantId} AND id = ${id}`,
    );
    if (!rows[0]) throw new Error(`no unit ${id}`);
    return rows[0];
  });
}

type EventRow = {
  from_status: string | null;
  to_status: string;
  document_type: string;
  movement_id: string | null;
};

async function events(serialId: string): Promise<EventRow[]> {
  return run(async (tx) => {
    const { rows } = await tx.execute<EventRow>(
      sql`SELECT from_status, to_status, document_type, movement_id FROM app.stock_serial_events
          WHERE tenant_id = ${scopeA.tenantId} AND serial_id = ${serialId} ORDER BY changed_at, id`,
    );
    return rows;
  });
}

async function links(serialId: string): Promise<string[]> {
  return run(async (tx) => {
    const { rows } = await tx.execute<{ movement_id: string }>(
      sql`SELECT movement_id FROM app.stock_movement_serials
          WHERE tenant_id = ${scopeA.tenantId} AND serial_id = ${serialId} ORDER BY created_at, id`,
    );
    return rows.map((r) => r.movement_id);
  });
}

async function count(table: 'stock_serials' | 'stock_movements', itemId: string): Promise<number> {
  return run(async (tx) => {
    const { rows } = await tx.execute<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM ${sql.identifier('app')}.${sql.identifier(table)}
          WHERE tenant_id = ${scopeA.tenantId} AND item_id = ${itemId}`,
    );
    return Number(rows[0]?.n ?? 0);
  });
}

const idOf = (map: Map<string, string>, serialNo: string): string => {
  const id = map.get(serialNo);
  if (!id) throw new Error(`no unit ${serialNo}`);
  return id;
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  unitId = await insertId(
    sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scopeA.tenantId} AND code = 'pcs'`,
  );
  categoryId = await insertId(
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scopeA.tenantId}, 'HW', 'Hardware') RETURNING id`,
  );
  const warehouseId = await insertId(
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'W1', 'W1', true) RETURNING id`,
  );
  for (const [key, code, kind] of [
    ['main', 'MAIN', 'storage'],
    ['shelf', 'SHELF', 'storage'],
    ['quarantine', 'QUARANTINE', 'quarantine'],
  ] as const) {
    const locationId = await insertId(
      sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${warehouseId}, ${code}, ${code}, ${kind})
          RETURNING id`,
    );
    places[key] = { warehouseId, locationId, batchId: null };
  }
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('a receipt enters units at their own cost with one history line each', () => {
  it('a receipt enters units at their own cost with one history line each', async () => {
    const item = await newSerialItem();
    const [posted] = await run((tx) =>
      ledger.postIn(tx, scopeA, userActor(), doc('receipt'), [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId: item,
          place: places.main,
          quantity: '2',
          valueNpr: '250.00',
          newSerials: [
            { serialNo: 'SN-1', costNpr: '100.00' },
            { serialNo: 'SN-2', costNpr: '150.00' },
          ],
        },
      ]),
    );
    const rows = await units(item);
    expect(rows.map((r) => [r.serial_no, r.status, r.location_id, r.cost_npr])).toEqual([
      ['SN-1', 'in_stock', places.main.locationId, '100.00'],
      ['SN-2', 'in_stock', places.main.locationId, '150.00'],
    ]);
    for (const row of rows) {
      expect(await events(row.id)).toEqual([
        {
          from_status: null,
          to_status: 'in_stock',
          document_type: 'receipt',
          movement_id: posted?.movementId,
        },
      ]);
      expect(await links(row.id)).toEqual([posted?.movementId]);
    }
    expect(posted?.serials.map((s) => [s.serialNo, s.costNpr])).toEqual([
      ['SN-1', '100.00'],
      ['SN-2', '150.00'],
    ]);
  });
});
describe('refuses a live duplicate, also across receipts and in one entry', () => {
  it('refuses a live duplicate, also across receipts and in one entry', async () => {
    const item = await newSerialItem();
    await receiveUnits(item, [
      ['SN-1', '100.00'],
      ['SN-2', '150.00'],
    ]);
    const movementsBefore = await count('stock_movements', item);
    const again = await failure(receiveUnits(item, [['sn-1', '90.00']]));
    expect(again).toMatchObject({ status: 422, code: 'serial_duplicate' });
    expect(again.message.startsWith('Serial sn-1 is already')).toBe(true);
    expect(await count('stock_serials', item)).toBe(2);
    expect(await count('stock_movements', item)).toBe(movementsBefore);
    expect(
      await failure(
        receiveUnits(item, [
          ['SN-9', '1.00'],
          ['sn-9', '1.00'],
        ]),
      ),
    ).toEqual({ status: 422, code: 'serial_duplicate', message: 'Serial sn-9 is entered twice.' });
    expect(await count('stock_serials', item)).toBe(2);
  });
});
describe('a removed or returned unit comes back as the same record', () => {
  it('a removed or returned unit comes back as the same record', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [
      ['SN-1', '100.00'],
      ['SN-2', '150.00'],
    ]);
    const sn1 = idOf(ids, 'SN-1');
    const sn2 = idOf(ids, 'SN-2');

    await postOut(item, 'receipt_reversal', [sn1], places.main, '100.00');
    expect(await unit(sn1)).toMatchObject({ status: 'removed', location_id: null });
    const back = await receiveUnits(item, [['SN-1', '120.00']]);
    expect(back.get('SN-1')).toBe(sn1);
    expect(await unit(sn1)).toMatchObject({
      status: 'in_stock',
      location_id: places.main.locationId,
      cost_npr: '120.00',
      version: 3,
    });
    expect((await events(sn1)).at(-1)).toMatchObject({
      from_status: 'removed',
      to_status: 'in_stock',
    });

    await postOut(item, 'vendor_return', [sn2], places.main, '150.00');
    expect(await unit(sn2)).toMatchObject({ status: 'returned_to_vendor', location_id: null });
    const returned = await receiveUnits(item, [['SN-2', '140.00']]);
    expect(returned.get('SN-2')).toBe(sn2);
    expect(await unit(sn2)).toMatchObject({ status: 'in_stock', cost_npr: '140.00', version: 3 });
    expect((await events(sn2)).at(-1)).toMatchObject({
      from_status: 'returned_to_vendor',
      to_status: 'in_stock',
    });
    expect(await count('stock_serials', item)).toBe(2);
  });
});
describe('the unit leaves at its own cost', () => {
  it('the unit leaves at its own cost', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [
      ['SN-1', '100.00'],
      ['SN-2', '150.00'],
    ]);
    const [issued] = await postOut(item, 'issue', [idOf(ids, 'SN-2')]);
    expect(issued?.valueNpr).toBe('-150.00');
    const [pool] = await run((tx) => ledger.coverage(tx, scopeA, [item]));
    expect(pool).toMatchObject({ onHand: '1.0000', poolValueNpr: '100.00' });
    expect(await unit(idOf(ids, 'SN-2'))).toMatchObject({ status: 'issued', location_id: null });
  });
});
describe('refuses a transition the table does not allow, and a unit at another place', () => {
  it('refuses a transition the table does not allow, and a unit at another place', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [
      ['SN-1', '100.00'],
      ['SN-2', '150.00'],
    ]);
    await postOut(item, 'issue', [idOf(ids, 'SN-2')]);
    // Refused before the movement: SN-2's cost (150.00) is above the pool left (100.00), so a movement written first
    // would trip the cost pool's check and answer 500 instead of 409.
    expect(await failure(postOut(item, 'issue', [idOf(ids, 'SN-2')]))).toEqual({
      status: 409,
      code: 'serial_not_available',
      message: 'Serial SN-2 is Issued and not at this location.',
    });
    // A unit at the right place whose status the table refuses: the movement is written, change() refuses, and the
    // whole transaction rolls back.
    const quarantined = await receiveUnits(item, [['SN-Q', '20.00']], places.quarantine);
    const movementsBefore = await count('stock_movements', item);
    expect(
      await failure(postOut(item, 'issue', [idOf(quarantined, 'SN-Q')], places.quarantine)),
    ).toEqual({
      status: 409,
      code: 'serial_not_available',
      message: 'Serial SN-Q is Quarantine and cannot become Issued.',
    });
    expect(await count('stock_movements', item)).toBe(movementsBefore);
    expect(await failure(postOut(item, 'issue', [idOf(ids, 'SN-1')], places.shelf))).toEqual({
      status: 409,
      code: 'serial_not_available',
      message: 'Serial SN-1 is not at this location.',
    });
    expect(await failure(postOut(item, 'issue', [randomUUID()]))).toEqual({
      status: 409,
      code: 'serial_not_available',
      message: 'A chosen serial number is not available.',
    });
    expect(await unit(idOf(ids, 'SN-1'))).toMatchObject({ status: 'in_stock' });
  });
});
describe('a transfer keeps the status and writes one line with the same from and to', () => {
  it('a transfer keeps the status and writes one line with the same from and to', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [['SN-1', '100.00']]);
    const sn1 = idOf(ids, 'SN-1');
    const moved = await move(item, [sn1], places.main, places.shelf);
    const transferIn = moved.find((m) => m.movementType === 'transfer_in');
    expect(await unit(sn1)).toMatchObject({
      status: 'in_stock',
      location_id: places.shelf.locationId,
    });
    expect((await events(sn1)).at(-1)).toEqual({
      from_status: 'in_stock',
      to_status: 'in_stock',
      document_type: 'stock_transfer',
      movement_id: transferIn?.movementId,
    });
    await move(item, [sn1], places.shelf, places.quarantine);
    expect(await unit(sn1)).toMatchObject({
      status: 'quarantine',
      location_id: places.quarantine.locationId,
    });
    await move(item, [sn1], places.quarantine, places.main);
    expect(await unit(sn1)).toMatchObject({
      status: 'in_stock',
      location_id: places.main.locationId,
    });
  });
});
describe('a unit can be traced from receipt to customer', () => {
  it('a unit can be traced from receipt to customer', async () => {
    const salesOrderId = await withTx(db, scopeA, systemActor('test'), async (tx) => {
      const one = async (q: ReturnType<typeof sql>) =>
        (await tx.execute<{ id: string }>(q)).rows[0]?.id ?? '';
      const quotationId = await one(
        sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`QT-${randomUUID().slice(0, 8)}`},
                    ${f.customerPartyId}, ${f.opportunityId}) RETURNING id`,
      );
      const versionId = await one(
        sql`INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${quotationId}, 1, 'NPR', '2026-11-09', '2026-12-09') RETURNING id`,
      );
      return one(
        sql`INSERT INTO app.sales_orders (tenant_id, organization_id, number, seq, fiscal_year, customer_party_id,
              quotation_id, quotation_version_id, status, currency, subtotal, discount_amount, taxable_amount, tax_amount,
              total, fx_rate, amount_npr, credit_days, confirmed_at)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'SO-2083/84-00001', 1, '2083/84', ${f.customerPartyId},
              ${quotationId}, ${versionId}, 'confirmed', 'NPR', 100.00, 0, 100.00, 13.00, 113.00, 1,
              113.00, 30, now()) RETURNING id`,
      );
    });
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [['SN-1', '100.00']]);
    const sn1 = idOf(ids, 'SN-1');
    const deliveryOrderId = randomUUID();
    const lineId = randomUUID();
    await run((tx) =>
      ledger.reserve(
        tx,
        scopeA,
        userActor(),
        { sourceType: 'delivery_order', sourceId: deliveryOrderId },
        [
          {
            sourceLineId: lineId,
            itemId: item,
            place: places.main,
            quantity: '1',
            serialIds: [sn1],
          },
        ],
      ),
    );
    expect(await unit(sn1)).toMatchObject({ status: 'reserved' });
    expect((await events(sn1)).at(-1)).toMatchObject({ to_status: 'reserved', movement_id: null });
    expect(await links(sn1)).toHaveLength(1);

    await run((tx) =>
      ledger.postOut(
        tx,
        scopeA,
        userActor(),
        {
          sourceType: 'delivery_order',
          sourceId: deliveryOrderId,
          occurredOn: kathmanduDay(new Date()),
        },
        [
          {
            sourceLineId: lineId,
            movementType: 'delivery',
            itemId: item,
            place: places.main,
            quantity: '1',
            fromReservation: true,
            serialIds: [sn1],
            delivery: {
              customerPartyId: f.customerPartyId,
              salesOrderId,
              projectId: null,
              deliveryOrderLineId: randomUUID(),
              customerWarrantyUntil: '2027-12-31',
            },
          },
        ],
      ),
    );
    expect(await unit(sn1)).toMatchObject({
      status: 'delivered',
      location_id: null,
      customer_party_id: f.customerPartyId,
      sales_order_id: salesOrderId,
      customer_warranty_until: '2027-12-31',
    });
    expect((await events(sn1)).map((e) => [e.document_type, e.from_status, e.to_status])).toEqual([
      ['receipt', null, 'in_stock'],
      ['delivery_order', 'in_stock', 'reserved'],
      ['delivery_order', 'reserved', 'delivered'],
    ]);
  });
});
describe('two receipts of the same new number at the same time: one passes', () => {
  it('two receipts of the same new number at the same time: one passes', async () => {
    const item = await newSerialItem();
    const results = await Promise.allSettled([
      receiveUnits(item, [['SN-77', '10.00']]),
      receiveUnits(item, [['SN-77', '10.00']]),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    const reason: unknown = rejected?.status === 'rejected' ? rejected.reason : undefined;
    expect(reason).toBeInstanceOf(HttpException);
    expect((reason as HttpException).getResponse()).toMatchObject({ code: 'serial_duplicate' });
    expect(await count('stock_serials', item)).toBe(1);
  });
});
describe('adjusts unit costs and refuses a cost below zero', () => {
  it('adjusts unit costs and refuses a cost below zero', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [
      ['SN-1', '100.00'],
      ['SN-2', '150.00'],
    ]);
    const sn1 = idOf(ids, 'SN-1');
    const eventsBefore = (await events(sn1)).length;
    await run((tx) =>
      register.adjustCost(tx, scopeA, userActor(), [{ serialId: sn1, deltaNpr: '-10.00' }]),
    );
    expect(await unit(sn1)).toMatchObject({ cost_npr: '90.00', version: 2 });
    expect(await events(sn1)).toHaveLength(eventsBefore);
    expect(
      await failure(
        run((tx) =>
          register.adjustCost(tx, scopeA, userActor(), [{ serialId: sn1, deltaNpr: '-1000.00' }]),
        ),
      ),
    ).toEqual({ message: 'serial register: a unit cost cannot go below zero' });

    // Through the ledger (a fresh item, so the pool equals the sum of its units): the units move with the pool.
    const revalued = await newSerialItem();
    const units2 = await receiveUnits(revalued, [
      ['SN-1', '100.00'],
      ['SN-2', '150.00'],
    ]);
    const r1 = idOf(units2, 'SN-1');
    const r2 = idOf(units2, 'SN-2');
    await run((tx) =>
      ledger.revalue(tx, scopeA, userActor(), doc('stock_adjustment'), [
        {
          sourceLineId: randomUUID(),
          itemId: revalued,
          deltaNpr: '30.00',
          serialDeltas: [
            { serialId: r1, deltaNpr: '10.00' },
            { serialId: r2, deltaNpr: '20.00' },
          ],
        },
      ]),
    );
    expect((await unit(r1)).cost_npr).toBe('110.00');
    expect((await unit(r2)).cost_npr).toBe('170.00');
    const [pool] = await run((tx) => ledger.coverage(tx, scopeA, [revalued]));
    expect(pool).toMatchObject({ onHand: '2.0000', poolValueNpr: '280.00' });
  });
});
// Lead ruling (2026-12-06): S22's ledger calls lockUnits once per line, so the register takes a per-item advisory lock
// before any unit row. The transactions here skip the eager tenant lock (audit 'lazy'), which would otherwise
// serialise them before the register is reached.
describe('two commands lock units of one item in opposite orders without a deadlock', () => {
  it('two commands lock units of one item in opposite orders without a deadlock', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [
      ['SN-A', '10.00'],
      ['SN-B', '10.00'],
    ]);
    const a = idOf(ids, 'SN-A');
    const b = idOf(ids, 'SN-B');
    const lock = (tx: DbTransaction, serialId: string) =>
      register.lockUnits(tx, scopeA, userActor(), {
        itemId: item,
        serialIds: [serialId],
        at: null,
      });
    let firstHeld!: () => void;
    const t1HoldsB = new Promise<void>((resolve) => (firstHeld = resolve));
    let secondStarted!: () => void;
    const t2Started = new Promise<void>((resolve) => (secondStarted = resolve));

    const t1 = withTx(
      db,
      scopeA,
      userActor(),
      async (tx) => {
        await lock(tx, b);
        firstHeld();
        await t2Started;
        await new Promise((resolve) => setTimeout(resolve, 300));
        await lock(tx, a);
      },
      { audit: 'lazy' },
    );
    await Promise.race([t1HoldsB, t1]);
    const t2 = withTx(
      db,
      scopeA,
      userActor(),
      async (tx) => {
        secondStarted();
        await lock(tx, a);
        await lock(tx, b);
      },
      { audit: 'lazy' },
    );
    const results = await Promise.allSettled([t1, t2]);
    // A rejection shows its Postgres code: 40P01 is the deadlock the item lock prevents.
    const outcome = (r: PromiseSettledResult<void>): string =>
      r.status === 'fulfilled'
        ? 'ok'
        : ((r.reason as { cause?: { code?: string } }).cause?.code ?? String(r.reason));
    expect(results.map(outcome)).toEqual(['ok', 'ok']);
  });
});

describe('operation-specific serial eligibility', () => {
  it('holds the serial item lock before posting a fresh receipt movement', async () => {
    const item = await newSerialItem();
    const enter = register.enter.bind(register);
    const spy = vi.spyOn(register, 'enter').mockImplementationOnce(async (...args) => {
      // The ledger has already written the movement (and therefore holds its cost lock).
      // Another transaction must not be able to acquire the serial lock at this point.
      const { rows } = await appPool.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1::text, 0)) AS acquired',
        [serialItemLockKey(scopeA, item)],
      );
      expect(rows[0]?.acquired).toBe(false);
      return enter(...args);
    });
    try {
      await receiveUnits(item, [['SN-LOCK', '10.00']]);
      expect(spy).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
  });

  it('does not move a reserved unit using another unit’s available quantity', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [
      ['HELD', '10.00'],
      ['FREE', '20.00'],
    ]);
    const held = idOf(ids, 'HELD');
    await run((tx) =>
      ledger.reserve(
        tx,
        scopeA,
        userActor(),
        { sourceType: 'delivery_order', sourceId: randomUUID() },
        [
          {
            sourceLineId: randomUUID(),
            itemId: item,
            place: places.main,
            quantity: '1',
            serialIds: [held],
          },
        ],
      ),
    );
    const before = await count('stock_movements', item);
    expect(await failure(move(item, [held], places.main, places.shelf))).toMatchObject({
      status: 409,
      code: 'serial_not_available',
    });
    expect(await unit(held)).toMatchObject({
      status: 'reserved',
      location_id: places.main.locationId,
    });
    expect(await count('stock_movements', item)).toBe(before);
  });

  it('refuses an issue reversal for a unit already in stock', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [['SN-1', '10.00']]);
    const sn = idOf(ids, 'SN-1');
    const before = await count('stock_movements', item);
    expect(
      await failure(
        run((tx) =>
          ledger.postIn(tx, scopeA, userActor(), doc('stock_issue'), [
            {
              sourceLineId: randomUUID(),
              itemId: item,
              place: places.main,
              quantity: '1',
              movementType: 'issue_reversal',
              valueNpr: '10.00',
              returningSerialIds: [sn],
            },
          ]),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'serial_not_available' });
    expect(await count('stock_movements', item)).toBe(before);
    const [pool] = await run((tx) => ledger.coverage(tx, scopeA, [item]));
    expect(pool).toMatchObject({ onHand: '1.0000', poolValueNpr: '10.00' });
  });

  it('refuses a customer return of a unit already in quarantine', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [['SN-Q', '10.00']], places.quarantine);
    const sn = idOf(ids, 'SN-Q');
    const before = await count('stock_movements', item);
    expect(
      await failure(
        run((tx) =>
          ledger.postIn(tx, scopeA, userActor(), doc('stock_return'), [
            {
              sourceLineId: randomUUID(),
              itemId: item,
              place: places.quarantine,
              quantity: '1',
              movementType: 'customer_return',
              valueNpr: '10.00',
              returningSerialIds: [sn],
            },
          ]),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'serial_not_available' });
    expect(await count('stock_movements', item)).toBe(before);
    const [pool] = await run((tx) => ledger.coverage(tx, scopeA, [item]));
    expect(pool).toMatchObject({ onHand: '1.0000', poolValueNpr: '10.00' });
  });

  it('refuses to allocate pool value to an issued unit', async () => {
    const item = await newSerialItem();
    const ids = await receiveUnits(item, [
      ['SN-1', '10.00'],
      ['SN-2', '20.00'],
    ]);
    const issued = idOf(ids, 'SN-1');
    await postOut(item, 'issue', [issued]);
    const before = await count('stock_movements', item);
    expect(
      await failure(
        run((tx) =>
          ledger.revalue(tx, scopeA, userActor(), doc('stock_adjustment'), [
            {
              sourceLineId: randomUUID(),
              itemId: item,
              deltaNpr: '5.00',
              serialDeltas: [{ serialId: issued, deltaNpr: '5.00' }],
            },
          ]),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'serial_not_available' });
    expect(await unit(issued)).toMatchObject({ cost_npr: '10.00', status: 'issued' });
    expect(await count('stock_movements', item)).toBe(before);
    const [pool] = await run((tx) => ledger.coverage(tx, scopeA, [item]));
    expect(pool).toMatchObject({ onHand: '1.0000', poolValueNpr: '20.00' });
  });
});

it('overlapping release retries return normally and record one release', async () => {
  const item = await newSerialItem();
  const ids = await receiveUnits(item, [['SN-HELD', '10.00']]);
  const sn = idOf(ids, 'SN-HELD');
  const source = { sourceType: 'delivery_order' as const, sourceId: randomUUID() };
  const lineId = randomUUID();
  await run((tx) =>
    ledger.reserve(tx, scopeA, userActor(), source, [
      { sourceLineId: lineId, itemId: item, place: places.main, quantity: '1', serialIds: [sn] },
    ]),
  );
  const release = (tx: DbTransaction) =>
    ledger.release(tx, scopeA, userActor(), source, [{ sourceLineId: lineId, serialIds: [sn] }]);
  let released!: () => void;
  const firstReleased = new Promise<void>((resolve) => (released = resolve));
  let commit!: () => void;
  const allowCommit = new Promise<void>((resolve) => (commit = resolve));
  const first = withTx(
    db,
    scopeA,
    userActor(),
    async (tx) => {
      await release(tx);
      released();
      await allowCommit;
    },
    { audit: 'lazy' },
  );
  await Promise.race([firstReleased, first]);
  const retry = withTx(db, scopeA, userActor(), release, { audit: 'lazy' });
  // First transaction still holds the balance lock, so the retry sees the original open reservation.
  await new Promise((resolve) => setTimeout(resolve, 300));
  commit();
  const results = await Promise.allSettled([first, retry]);
  expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
  expect(await unit(sn)).toMatchObject({ status: 'in_stock' });
  expect((await events(sn)).map((event) => event.to_status)).toEqual([
    'in_stock',
    'reserved',
    'in_stock',
  ]);
});

it('revaluation replay returns its original movement even if the serial leaves while it waits', async () => {
  const item = await newSerialItem();
  const ids = await receiveUnits(item, [
    ['SN-1', '10.00'],
    ['SN-2', '20.00'],
  ]);
  const sn = idOf(ids, 'SN-1');
  const document = doc('stock_adjustment');
  const line = {
    sourceLineId: randomUUID(),
    itemId: item,
    deltaNpr: '5.00',
    serialDeltas: [{ serialId: sn, deltaNpr: '5.00' }],
  };
  const revalue = (tx: DbTransaction) => ledger.revalue(tx, scopeA, userActor(), document, [line]);
  let posted!: () => void;
  const firstPosted = new Promise<void>((resolve) => (posted = resolve));
  let commit!: () => void;
  const allowCommit = new Promise<void>((resolve) => (commit = resolve));
  const first = withTx(
    db,
    scopeA,
    userActor(),
    async (tx) => {
      const result = await revalue(tx);
      posted();
      await allowCommit;
      return result;
    },
    { audit: 'lazy' },
  );
  await Promise.race([firstPosted, first]);
  const issue = withTx(
    db,
    scopeA,
    userActor(),
    (tx) =>
      ledger.postOut(tx, scopeA, userActor(), doc('stock_issue'), [
        {
          sourceLineId: randomUUID(),
          itemId: item,
          movementType: 'issue',
          place: places.main,
          quantity: '1',
          serialIds: [sn],
        },
      ]),
    { audit: 'lazy' },
  );
  // Queue the issue ahead of the replay on the serial-item lock.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const replay = withTx(db, scopeA, userActor(), revalue, { audit: 'lazy' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  commit();
  const results = await Promise.allSettled([first, issue, replay]);
  expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
  expect(await replay).toEqual(await first);
  expect(await unit(sn)).toMatchObject({ status: 'issued', cost_npr: '15.00' });
  const [pool] = await run((tx) => ledger.coverage(tx, scopeA, [item]));
  expect(pool).toMatchObject({ onHand: '1.0000', poolValueNpr: '20.00' });
});
