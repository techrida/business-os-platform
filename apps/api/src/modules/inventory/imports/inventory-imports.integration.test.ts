// Real database integration tests of inventory CSV imports (P7 unit S38).
import { randomUUID } from 'node:crypto';

import { STOCK_IMPORT_MAX_BYTES, type Permission, type Scope } from '@bos/contracts';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Actor } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { CatalogueItemsService } from '../../catalogue/catalogue-items.service';
import type { CatalogueCaller } from '../../catalogue/catalogue.caller';
import { NoopStockAvailabilityAdapter } from '../ports/noop-stock-availability.adapter';
import { InventoryImportsController } from './inventory-imports.controller';
import {
  closeStockAdjustmentsFixture,
  createStockAdjustmentsFixture,
  type StockAdjustmentsFixture,
} from '../adjustments/test/stock-adjustments.fixture';
import { InventoryImportsService } from './inventory-imports.service';

type ImportRole = 'accountant' | 'finance' | 'procurement' | 'warehouse';

const userFor = (f: StockAdjustmentsFixture, role: ImportRole): string =>
  role === 'accountant'
    ? f.users.accountant
    : role === 'finance'
      ? f.users.finance
      : role === 'procurement'
        ? f.users.management
        : f.users.founder;

let f: StockAdjustmentsFixture;
let imports: InventoryImportsService;
let scope: StockAdjustmentsFixture['scopeA'];
let seed: Awaited<ReturnType<typeof setupItems>>;
let retiredWarehouseId: string;
let role: ImportRole;
let grants: Principal['grants'];

const grantsFor = (value: ImportRole): Principal['grants'] => {
  const result = new Map<Permission, Scope>();
  if (value !== 'warehouse') result.set('catalogue.write', 'all');
  if (value === 'accountant' || value === 'finance') {
    result.set('inventory.adjustment.request', 'all');
    result.set('inventory.cost.read', 'all');
  }
  if (value === 'finance') result.set('catalogue.price.write', 'all');
  return result;
};

function as(next: ImportRole): void {
  role = next;
  grants = grantsFor(next);
}

const actor = (): Actor => ({
  kind: 'user',
  id: userFor(f, role),
  correlationId: `stock-import-test:${randomUUID()}`,
});

const principalNow = (): Principal => ({
  userId: userFor(f, role),
  zitadelUserId: `stock-import:${role}`,
  ...scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: f.idpOrgId,
  roles: [],
  departmentId: null,
  status: 'active',
  grants,
});

const caller = {
  current: () => ({ scope, actor: actor(), principal: principalNow() }),
};

const authz = {
  assert(permission: Permission): void {
    if (!grants.has(permission)) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
  },
};

async function setupItems() {
  const created = await f.run(async (tx) => {
    const unit = await tx.execute<{ id: string }>(sql`
      SELECT id FROM app.sales_units WHERE tenant_id = ${scope.tenantId} AND code = 'pcs' LIMIT 1
    `);
    const hw = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.catalog_categories (tenant_id, code, name)
      VALUES (${scope.tenantId}, 'HW', 'Hardware') RETURNING id
    `);
    await tx.execute(sql`
      INSERT INTO app.catalog_categories (tenant_id, code, name, status, retired_at)
      VALUES (${scope.tenantId}, 'OLD', 'Retired', 'retired', now())
    `);
    const create = async (code: string, tracking: 'none' | 'serial' | 'batch') => {
      const result = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scope.tenantId}, ${code}, ${code}, 'stock', ${tracking}, ${unit.rows[0]!.id}, ${hw.rows[0]!.id})
        RETURNING id
      `);
      return result.rows[0]!.id;
    };
    const cab = await create('CAB-01', 'none');
    const phn = await create('PHN-01', 'serial');
    const bat = await create('BAT-01', 'batch');
    const main = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
      VALUES (${scope.tenantId}, ${scope.organizationId}, ${f.warehouseId}, 'MAIN', 'Main', 'storage')
      RETURNING id
    `);
    await tx.execute(sql`
      INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
      VALUES (${scope.tenantId}, ${scope.organizationId}, ${f.warehouseId}, 'QUARANTINE', 'Quarantine', 'quarantine')
    `);
    const retiredWarehouse = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouses (tenant_id, organization_id, code, name, status, retired_at)
      VALUES (${scope.tenantId}, ${scope.organizationId}, 'OLD-W', 'Retired warehouse', 'retired', now())
      RETURNING id
    `);
    return {
      unitId: unit.rows[0]!.id,
      categoryId: hw.rows[0]!.id,
      cab,
      phn,
      bat,
      mainLocationId: main.rows[0]!.id,
      retiredWarehouseId: retiredWarehouse.rows[0]!.id,
    };
  });
  await f.run((tx) =>
    f.ledger.postIn(
      tx,
      scope,
      f.actor(),
      { sourceType: 'receipt', sourceId: randomUUID(), occurredOn: f.date() },
      [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId: created.phn,
          place: { warehouseId: f.warehouseId, locationId: created.mainLocationId, batchId: null },
          quantity: '1',
          valueNpr: '500.00',
          newSerials: [{ serialNo: 'SN-0001', costNpr: '500.00' }],
        },
      ],
    ),
  );
  retiredWarehouseId = created.retiredWarehouseId;
  return created;
}

const itemCsv = (rows: string[]): string =>
  [
    'code,name,item_type,tracking,unit,category_code,hs_code,brand,model,warranty_months,sale_price,sale_currency,standard_cost',
    ...rows,
  ].join('\n');

function csvRequest(contentType: string, body: Buffer) {
  return {
    headers: { 'content-type': contentType, 'content-length': String(body.length) },
    async *[Symbol.asyncIterator]() {
      yield body;
    },
  } as never;
}

beforeAll(async () => {
  f = await createStockAdjustmentsFixture();
  scope = f.scopeA;
  seed = await setupItems();
  const catalogueCaller = caller as unknown as CatalogueCaller;
  const catalogueItems = new CatalogueItemsService(
    f.db,
    catalogueCaller,
    f.audit,
    new EventsService(),
    new NoopStockAvailabilityAdapter(),
  );
  imports = new InventoryImportsService(
    f.db,
    authz as never,
    caller as never,
    catalogueItems,
    f.service,
    f.audit,
    () => new Date('2026-12-16T12:00:00.000Z'),
  );
}, 240_000);

afterAll(async () => {
  if (f) await closeStockAdjustmentsFixture(f);
});

beforeEach(() => {
  f.as('accountant');
  f.useScope(f.scopeA);
  scope = f.scopeA;
  as('accountant');
});

async function countItems(): Promise<number> {
  const result = await f.run((tx) =>
    tx.execute<{ count: string }>(sql`
      SELECT count(*)::text AS count FROM app.catalog_items WHERE tenant_id = ${scope.tenantId}
    `),
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function auditCount(action: string, entityId?: string): Promise<number> {
  const result = await f.ownerPool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM audit.audit_events WHERE action = $1 AND ($2::text IS NULL OR entity_id = $2::text)`,
    [action, entityId ?? null],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function failure(run: () => Promise<unknown>): Promise<{
  status: number;
  code?: string;
  reason?: string;
  message?: string;
}> {
  try {
    await run();
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse();
      return {
        status: error.getStatus(),
        ...(typeof body === 'object' && body !== null ? body : { message: String(body) }),
      } as { status: number; code?: string; reason?: string; message?: string };
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('inventory imports integration', () => {
  it('A1 item preview lists row errors and writes nothing', async () => {
    const before = await countItems();
    const detail = await imports.preview(
      'items',
      'items.csv',
      itemCsv([
        'NEW-01,New cable,stock,none,pcs,HW,,,,,,,',
        'cab-01,Existing cable,stock,none,pcs,HW,,,,,,,',
        'BAD-01,Bad thing,goods,none,pcs,HW,,,,,,,',
        'NEW-01,Repeated cable,stock,none,pcs,HW,,,,,,,',
      ]),
      null,
    );

    expect(detail).toMatchObject({
      kind: 'items',
      status: 'previewed',
      rowCount: 4,
      validCount: 1,
      duplicateCount: 2,
      errorCount: 1,
    });
    expect(await countItems()).toBe(before);
    expect(await auditCount('inventory.import.previewed', detail.id)).toBe(1);
  });

  it('A2 item commit creates the valid rows and a second import of the same file skips them', async () => {
    const csv = itemCsv(['NEW-02,New cable,stock,none,pcs,HW,,,,,,,']);
    const preview = await imports.preview('items', 'items.csv', csv, null);
    const first = await imports.commit(preview.id);
    expect(first).toMatchObject({ status: 'committed', createdCount: 1, validCount: 0 });
    expect(first.rows[0]).toMatchObject({ status: 'created', recordId: expect.any(String) });
    const itemId = first.rows[0]!.recordId;
    expect(itemId).toBeTruthy();
    const item = await f.run((tx) =>
      tx.execute<{ is_sold: boolean; is_purchased: boolean }>(sql`
      SELECT is_sold, is_purchased FROM app.catalog_items
      WHERE tenant_id = ${scope.tenantId} AND id = ${itemId}
    `),
    );
    expect(item.rows[0]).toEqual({ is_sold: true, is_purchased: true });
    expect(await auditCount('inventory.import.committed', preview.id)).toBe(1);
    expect(await auditCount('catalogue.item.created', itemId!)).toBe(1);

    expect(await imports.commit(preview.id)).toEqual(first);
    const repeated = await imports.preview('items', 'items.csv', csv, null);
    expect(repeated).toMatchObject({ validCount: 0, duplicateCount: 1 });
    expect(await failure(() => imports.commit(repeated.id))).toMatchObject({
      status: 409,
      message: 'No row is ready to import.',
    });
  });

  it('A3 a sale price needs the price grant and is dated today', async () => {
    const pricedCsv = itemCsv(['PRICE-01,Router,stock,none,pcs,HW,,,,,450.00,NPR,']);
    const denied = await imports.preview('items', 'priced.csv', pricedCsv, null);
    expect(denied.rows[0]).toMatchObject({
      status: 'error',
      issues: [expect.objectContaining({ column: 'sale_price' })],
    });

    as('finance');
    const preview = await imports.preview('items', 'priced.csv', pricedCsv, null);
    expect(preview.validCount).toBe(1);
    const committed = await imports.commit(preview.id);
    const itemId = committed.rows[0]!.recordId!;
    const prices = await f.run((tx) =>
      tx.execute<{ currency: string; unit_price: string; effective_from: string }>(sql`
      SELECT currency, unit_price::text, effective_from::text FROM app.catalog_item_prices
      WHERE tenant_id = ${scope.tenantId} AND item_id = ${itemId}
    `),
    );
    expect(prices.rows).toEqual([
      { currency: 'NPR', unit_price: '450.00', effective_from: '2026-12-16' },
    ]);

    const raceCsv = itemCsv([
      'RACE-01,Concurrent item,stock,none,pcs,HW,,,,,,,',
      'SAFE-01,Safe item,stock,none,pcs,HW,,,,,,,',
    ]);
    const racePreview = await imports.preview('items', 'race.csv', raceCsv, null);
    await f.run((tx) =>
      tx.execute(sql`
      INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
      VALUES (${scope.tenantId}, 'RACE-01', 'Concurrent item', 'stock', 'none', ${seed.unitId}, ${seed.categoryId})
    `),
    );
    const raced = await imports.commit(racePreview.id);
    expect(raced).toMatchObject({ status: 'committed', createdCount: 1, duplicateCount: 1 });
    expect(raced.rows.map((row) => row.status)).toEqual(['duplicate', 'created']);
  });

  it('A4 opening stock commit creates one draft adjustment that still needs approval', async () => {
    const csv = [
      'item_code,location_code,batch_no,expiry_on,serial_no,quantity,unit_value_npr,opening_case',
      'CAB-01,MAIN,,,,10,300.00,billed_before_books',
      'CAB-01,main,,,,5,300.00,billed_before_books',
      'CAB-01,MAIN,,,,1,310.00,billed_before_books',
      'PHN-01,MAIN,,,SN-NEW-1,,500.00,billed_before_books',
      'PHN-01,MAIN,,,SN-NEW-2,,500.00,billed_before_books',
    ].join('\n');
    const preview = await imports.preview('opening_stock', 'opening.csv', csv, f.warehouseId);
    expect(preview).toMatchObject({ validCount: 5, duplicateCount: 0, errorCount: 0 });
    const committed = await imports.commit(preview.id);
    expect(committed).toMatchObject({
      status: 'committed',
      createdCount: 5,
      adjustmentId: expect.any(String),
    });
    expect(
      committed.rows.every(
        (row) => row.status === 'created' && row.recordId === committed.adjustmentId,
      ),
    ).toBe(true);
    const adjustmentId = committed.adjustmentId!;
    const adjustment = await f.run((tx) =>
      tx.execute<{
        source: string;
        source_id: string;
        reason_code: string;
        status: string;
      }>(sql`
      SELECT source, source_id, reason_code, status FROM app.stock_adjustments
      WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND id = ${adjustmentId}
    `),
    );
    expect(adjustment.rows[0]).toEqual({
      source: 'import',
      source_id: preview.id,
      reason_code: 'opening_balance',
      status: 'draft',
    });
    const lines = await f.run((tx) =>
      tx.execute<{
        item_id: string;
        quantity_delta: string;
        unit_value_npr: string;
        opening_case: string;
      }>(sql`
      SELECT item_id, quantity_delta::text, unit_value_npr::text, opening_case
      FROM app.stock_adjustment_lines
      WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
        AND stock_adjustment_id = ${adjustmentId}
      ORDER BY line_no
    `),
    );
    expect(lines.rows).toEqual([
      {
        item_id: seed.cab,
        quantity_delta: '15.0000',
        unit_value_npr: '300.00',
        opening_case: 'billed_before_books',
      },
      {
        item_id: seed.cab,
        quantity_delta: '1.0000',
        unit_value_npr: '310.00',
        opening_case: 'billed_before_books',
      },
      {
        item_id: seed.phn,
        quantity_delta: '2.0000',
        unit_value_npr: '500.00',
        opening_case: 'billed_before_books',
      },
    ]);
    const movements = await f.run((tx) =>
      tx.execute<{ count: string }>(sql`
      SELECT count(*)::text AS count FROM app.stock_movements
      WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND source_id = ${adjustmentId}
    `),
    );
    const newSerials = await f.run((tx) =>
      tx.execute<{ count: string }>(sql`
      SELECT count(*)::text AS count FROM app.stock_serials
      WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
        AND lower(serial_no) IN ('sn-new-1', 'sn-new-2')
    `),
    );
    expect(movements.rows[0]?.count).toBe('0');
    expect(newSerials.rows[0]?.count).toBe('0');
  });

  it('A5 opening stock preview marks known serials and expense cases and writes nothing', async () => {
    const before = await f.run((tx) =>
      tx.execute<{ count: string }>(sql`
      SELECT count(*)::text AS count FROM app.stock_adjustments
      WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND source = 'import'
    `),
    );
    const csv = [
      'item_code,location_code,batch_no,expiry_on,serial_no,quantity,unit_value_npr,opening_case',
      'PHN-01,MAIN,,,SN-0001,,500.00,billed_before_books',
      'PHN-01,MAIN,,,SN-NEW-3,,500.00,billed_before_books',
      'PHN-01,MAIN,,,SN-NEW-3,,500.00,billed_before_books',
      'CAB-01,MAIN,,,,1,500.00,billed_expensed',
    ].join('\n');
    const preview = await imports.preview('opening_stock', 'serials.csv', csv, f.warehouseId);
    expect(preview).toMatchObject({ duplicateCount: 2, errorCount: 1, validCount: 1 });
    expect(preview.rows.map((row) => row.status)).toEqual([
      'duplicate',
      'valid',
      'duplicate',
      'error',
    ]);
    const after = await f.run((tx) =>
      tx.execute<{ count: string }>(sql`
      SELECT count(*)::text AS count FROM app.stock_adjustments
      WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND source = 'import'
    `),
    );
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);

    const refusal = await failure(() =>
      imports.preview('opening_stock', 'retired.csv', csv, retiredWarehouseId),
    );
    expect(refusal).toMatchObject({ status: 404, message: 'Warehouse not found' });
  });

  it('A6 grants decide who may run, see and list each kind', async () => {
    const itemBatch = await imports.preview(
      'items',
      'items.csv',
      itemCsv(['ACCESS-01,Access item,stock,none,pcs,HW,,,,,,,']),
      null,
    );
    const openingCsv = [
      'item_code,location_code,batch_no,expiry_on,serial_no,quantity,unit_value_npr,opening_case',
      'CAB-01,MAIN,,,,1,10.00,billed_before_books',
    ].join('\n');
    const openingBatch = await imports.preview(
      'opening_stock',
      'opening.csv',
      openingCsv,
      f.warehouseId,
    );

    as('procurement');
    const procurementBatch = await imports.preview(
      'items',
      'procurement.csv',
      itemCsv(['PROC-01,Procurement item,stock,none,pcs,HW,,,,,,,']),
      null,
    );
    expect(procurementBatch.status).toBe('previewed');
    expect(
      await failure(() =>
        imports.preview('opening_stock', 'opening.csv', openingCsv, f.warehouseId),
      ),
    ).toMatchObject({ status: 403 });
    expect(await failure(() => imports.get(openingBatch.id))).toMatchObject({ status: 403 });
    const listed = await imports.list({ kind: [], limit: 50, offset: 0 });
    expect(listed.length).toBeGreaterThanOrEqual(2);
    expect(listed.every((batch) => batch.kind === 'items')).toBe(true);
    expect(listed.some((batch) => batch.id === itemBatch.id)).toBe(true);

    as('warehouse');
    expect(
      await failure(() =>
        imports.preview(
          'items',
          'warehouse.csv',
          itemCsv(['WARE-01,Warehouse item,stock,none,pcs,HW,,,,,,,']),
          null,
        ),
      ),
    ).toMatchObject({ status: 403 });
  });

  it('A7 refuses unusable files through the controller', async () => {
    const controller = new InventoryImportsController(imports);
    expect(
      await failure(() =>
        controller.previewItems(
          { fileName: 'bad.csv' },
          csvRequest('application/json', Buffer.from('{}')),
        ),
      ),
    ).toMatchObject({ status: 415 });
    expect(
      await failure(() =>
        controller.previewItems(
          { fileName: 'large.csv' },
          csvRequest('text/csv', Buffer.alloc(STOCK_IMPORT_MAX_BYTES + 1)),
        ),
      ),
    ).toMatchObject({ status: 413 });
    expect(
      await failure(() =>
        controller.previewItems(
          { fileName: 'encoding.csv' },
          csvRequest('text/csv', Buffer.from([0xff, 0xfe, 0x00])),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request', reason: 'import_file_invalid' });

    const withControl = Buffer.from(
      itemCsv(['CTRL-01,Control\u0000 item,stock,none,pcs,HW,,,,,,,']),
    );
    expect(
      await failure(() =>
        controller.previewItems({ fileName: 'control.csv' }, csvRequest('text/csv', withControl)),
      ),
    ).toMatchObject({
      status: 400,
      reason: 'import_file_invalid',
      message: 'The file contains control characters. Re-save it as plain CSV UTF-8.',
    });

    const manyGroups = [
      'item_code,location_code,batch_no,expiry_on,serial_no,quantity,unit_value_npr,opening_case',
      ...Array.from(
        { length: 501 },
        (_, index) => `CAB-01,MAIN,,,,1,${(index + 1).toFixed(2)},billed_before_books`,
      ),
    ].join('\n');
    expect(
      await failure(() =>
        controller.previewOpeningStock(
          { fileName: 'many.csv', warehouseId: f.warehouseId },
          csvRequest('text/csv', Buffer.from(manyGroups)),
        ),
      ),
    ).toMatchObject({
      status: 400,
      reason: 'import_file_invalid',
      message: 'The file makes more than 500 adjustment lines. Split it by location or item.',
    });
  });

  it('A8 discard and the batch states', async () => {
    const csv = itemCsv(['DISCARD-01,Discard me,stock,none,pcs,HW,,,,,,,']);
    const preview = await imports.preview('items', 'discard.csv', csv, null);
    const discarded = await imports.discard(preview.id);
    expect(discarded.status).toBe('discarded');
    expect(await auditCount('inventory.import.discarded', preview.id)).toBe(1);
    expect(await failure(() => imports.commit(preview.id))).toMatchObject({
      status: 409,
      message: 'This import was discarded. Upload the file again.',
    });
    expect(await imports.discard(preview.id)).toEqual(discarded);

    const committedPreview = await imports.preview(
      'items',
      'committed.csv',
      itemCsv(['COMMIT-01,Commit me,stock,none,pcs,HW,,,,,,,']),
      null,
    );
    await imports.commit(committedPreview.id);
    expect(await failure(() => imports.discard(committedPreview.id))).toMatchObject({
      status: 409,
      message: 'This import is already done.',
    });
  });

  it('A9 scope and cost redaction', async () => {
    const entityA = scope;
    scope = f.scopeB;
    const entityBBatch = await imports.preview(
      'items',
      'entity-b.csv',
      itemCsv(['ENTITY-B-01,Entity B item,stock,none,pcs,HW,,,,,,,']),
      null,
    );
    scope = entityA;
    expect(await failure(() => imports.get(entityBBatch.id))).toMatchObject({
      status: 404,
      message: 'Import not found',
    });

    const openingCsv = [
      'item_code,location_code,batch_no,expiry_on,serial_no,quantity,unit_value_npr,opening_case',
      'CAB-01,MAIN,,,,1,123.45,billed_before_books',
    ].join('\n');
    const opening = await imports.preview('opening_stock', 'cost.csv', openingCsv, f.warehouseId);
    grants = new Map([['inventory.adjustment.request', 'all']]);
    const readWithoutCost = await imports.get(opening.id);
    expect(readWithoutCost.rows.every((row) => !('unit_value_npr' in row.values))).toBe(true);
  });
});
