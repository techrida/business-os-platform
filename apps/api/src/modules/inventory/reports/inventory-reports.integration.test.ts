import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InventoryReportsController } from './inventory-reports.controller';
import { InventoryReportsModule } from './inventory-reports.module';
import { InventoryReportsService } from './inventory-reports.service';
import { CAN_KEY } from '../../../platform/authz/decorators';
import { ReportsService } from '../../reports/reports.service';

import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { ON_HAND_SERIAL_STATUSES } from './inventory-report.rules';
import {
  createInventoryReportFixture,
  type InventoryReportFixture,
} from './testing/inventory-report-fixture';

describe('valuation', () => {
  let f: InventoryReportFixture;

  beforeAll(async () => {
    f = await createInventoryReportFixture();
  }, 120_000);

  afterAll(async () => {
    await f?.close();
  });

  it('valuation total equals the sum of cost pools; serial pools equal their units', async () => {
    f.as('finance');
    const { table } = await f.service.table('valuation', {});
    const rows = table.rows;
    const row = (item: string, warehouse: string) =>
      rows.find((r) => r.item === item && r.warehouse === warehouse);
    expect(row('CAB', 'W1')).toMatchObject({ quantity: '7', valueNpr: '770.00' });
    expect(row('CAB', 'W2')).toMatchObject({ quantity: '5', valueNpr: '550.00' });
    expect(row('INK', 'W1')).toMatchObject({ quantity: '4', valueNpr: '400.00' });
    expect(row('PHN', 'W1')).toMatchObject({ quantity: '1', valueNpr: '500.00' });
    const totals = await withTx(
      f.db,
      f.scopeA,
      { kind: 'user', id: f.users.finance, correlationId: 'inventory-report-test' },
      async (tx) => {
        const pool = await tx.execute<{
          value: string;
        }>(sql`SELECT COALESCE(sum(value_npr), 0)::text AS value FROM app.stock_item_costs
        WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}`);
        const serials = await tx.execute<{
          value: string;
        }>(sql`SELECT COALESCE(sum(cost_npr), 0)::text AS value FROM app.stock_serials
        WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId} AND item_id = ${f.ids.phn}
          AND status IN (${sql.join(
            ON_HAND_SERIAL_STATUSES.map((status) => sql`${status}`),
            sql`, `,
          )})`);
        return { pool: pool.rows[0]?.value, serials: serials.rows[0]?.value };
      },
      READ_ONLY,
    );
    expect(totals.pool).toBe('2220.00');
    expect(table.totals?.valueNpr).toBe(totals.pool);
    expect(totals.serials).toBe('500.00');
  });

  it('valuation as of a past date', async () => {
    f.as('finance');
    const beforeOut = await f.service.table('valuation', { asOf: '2026-11-12' });
    const row = (item: string, warehouse: string) =>
      beforeOut.table.rows.find((r) => r.item === item && r.warehouse === warehouse);
    expect(row('CAB', 'W1')).toMatchObject({ quantity: '10', valueNpr: '1100.00' });
    expect(row('CAB', 'W2')).toMatchObject({ quantity: '5', valueNpr: '550.00' });
    expect(row('PHN', 'W1')).toMatchObject({ quantity: '2', valueNpr: '1000.00' });
    const nov5 = await f.service.table('valuation', { asOf: '2026-11-05' });
    expect(nov5.table.rows.some((r) => r.item === 'CAB' && r.warehouse === 'W2')).toBe(false);
    await expect(f.service.table('valuation', { asOf: '2026-11-21' })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('inventory reports integration', () => {
  let f: InventoryReportFixture;

  beforeAll(async () => {
    f = await createInventoryReportFixture();
  }, 120_000);

  afterAll(async () => {
    await f?.close();
  });

  it('movements in a period, scoped to the entity', async () => {
    f.as('finance');
    const result = await f.service.table('movements', { from: '2026-11-10', to: '2026-11-15' });
    expect(result.total).toBe(3);
    expect(result.table.rows[0]).toMatchObject({ type: 'Delivery', occurredOn: '2026-11-15' });
    const w2 = await f.service.table('movements', { warehouseId: [f.ids.w2] });
    expect(w2.table.rows).toHaveLength(1);
    f.asEntityB();
    expect((await f.service.table('movements', {})).total).toBe(0);
    f.as('finance');
    await expect(
      f.service.table('movements', { from: '2026-11-16', to: '2026-11-15' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('serials and batches', async () => {
    f.as('finance');
    const serials = await f.service.table('serials', {});
    expect(serials.table.rows.find((row) => row.serialNo === 'P-1')).toMatchObject({
      status: 'Delivered',
      customer: 'Report Customer',
      customerWarrantyUntil: '2026-12-31',
    });
    expect(serials.table.rows.find((row) => row.serialNo === 'P-2')).toMatchObject({
      status: 'In stock',
      location: 'MAIN',
    });
    const batches = await f.service.table('batches', {});
    expect(batches.table.rows.find((row) => row.batchNo === 'B-1')).toMatchObject({
      expiryOn: '2027-01-31',
      quantity: '4',
    });
  });

  it('warranty ending within the window', async () => {
    f.as('finance');
    const sixty = await f.service.table('warranty', { withinDays: 60 });
    expect(sixty.table.rows).toHaveLength(1);
    expect(sixty.table.rows[0]).toMatchObject({
      serialNo: 'P-1',
      warranty: 'Customer',
      endsOn: '2026-12-31',
      daysLeft: '41',
    });
    expect((await f.service.table('warranty', { withinDays: 30 })).table.rows).toHaveLength(0);
    expect((await f.service.table('warranty', {})).table.rows).toHaveLength(1);
  });

  it('deliveries, returns, counts and reorder', async () => {
    f.as('finance');
    const deliveries = await f.service.table('deliveries', { from: '2026-11-01' });
    expect(deliveries.table.rows).toHaveLength(1);
    expect(deliveries.table.rows[0]).toMatchObject({ costNpr: '330.00' });
    const returns = await f.service.table('returns', {});
    expect(returns.table.rows.map((row) => row.kind).sort()).toEqual([
      'From customer',
      'To vendor',
    ]);
    expect(returns.table.rows.find((row) => row.kind === 'To vendor')).toMatchObject({
      billedNpr: '100.00',
      unbilledNpr: '230.00',
    });
    const counts = await f.service.table('counts', {});
    expect(counts.table.rows.find((row) => row.status === 'Closed')).toMatchObject({
      varianceQuantity: '1',
      varianceNpr: '-110.00',
      variancePercent: '7.1',
    });
    const reorder = await f.service.table('reorder', {});
    expect(reorder.table.rows).toHaveLength(1);
    expect(reorder.table.rows[0]).toMatchObject({
      item: 'CAB',
      warehouse: 'W1',
      available: '7',
      minQuantity: '8',
      onOrder: '0',
    });
    expect(reorder.table.rows[0]?.alertSince).toBeTruthy();
  });

  it('value columns are left out without inventory.cost.read', async () => {
    f.as('warehouse');
    const valuation = await f.service.table('valuation', {});
    expect(valuation.table.columns.some((column) => column.key === 'valueNpr')).toBe(false);
    expect(valuation.table.rows.every((row) => !('valueNpr' in row))).toBe(true);
    expect(valuation.table.totals).toBeNull();
    const returns = await f.service.table('returns', {});
    expect(returns.table.columns.some((column) => column.key === 'billedNpr')).toBe(false);
    f.as('finance');
    expect(
      (await f.service.table('valuation', {})).table.columns.some(
        (column) => column.key === 'valueNpr',
      ),
    ).toBe(true);
  });

  it('CSV holds every row with the visible labels', async () => {
    f.as('finance');
    const finance = await f.service.csv('valuation', {});
    expect(finance.filename).toBe('valuation.csv');
    expect(finance.body).toMatch(
      /^\uFEFF"Item","Name","Category","Warehouse","Quantity","Unit","Value \(NPR\)"\r\n/,
    );
    expect(finance.body.split('\r\n').filter(Boolean)).toHaveLength(5);
    f.as('warehouse');
    expect((await f.service.csv('valuation', {})).body).not.toContain('Value (NPR)');
    await expect(f.service.csv('stock', {})).rejects.toMatchObject({
      status: 400,
      response: { message: 'Unknown report' },
    });
  });

  it('grant required', () => {
    expect(Reflect.getMetadata(CAN_KEY, InventoryReportsController.prototype.report)).toBe(
      'inventory.report.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, InventoryReportsController.prototype.exportCsv)).toBe(
      'inventory.report.read',
    );
    expect(Reflect.getMetadata(CAN_KEY, InventoryReportsController.prototype.storeDesk)).toBe(
      'inventory.stock.read',
    );
  });

  it('valuation query count does not grow with rows', async () => {
    f.as('finance');
    const statements: string[] = [];
    const counted = await f.countedDb(statements);
    try {
      const service = new InventoryReportsService(
        counted.db,
        f.caller,
        f.gate as never,
        () => new Date('2026-11-20T04:00:00.000Z'),
      );
      await service.table('valuation', {});
      const n1 = statements.length;
      await f.insertMoreStock(5);
      await service.table('valuation', {});
      const n2 = statements.length - n1;
      expect(n2).toBe(n1);
      expect(n1).toBeLessThanOrEqual(6); // measured 6 statements on 2026-12-16
    } finally {
      await counted.close();
    }
  });

  it('movements query count does not grow with rows', async () => {
    f.as('finance');
    const statements: string[] = [];
    const counted = await f.countedDb(statements);
    try {
      const service = new InventoryReportsService(
        counted.db,
        f.caller,
        f.gate as never,
        () => new Date('2026-11-20T04:00:00.000Z'),
      );
      await service.table('movements', {});
      const n1 = statements.length;
      await f.insertMoreStock(5, 'MOVE');
      await service.table('movements', {});
      const n2 = statements.length - n1;
      expect(n2).toBe(n1);
      expect(n1).toBeLessThanOrEqual(6); // measured 6 statements on 2026-12-16
    } finally {
      await counted.close();
    }
  });

  it('the Store desk counts', async () => {
    f.as('finance');
    expect(await f.service.storeDesk()).toEqual({
      receiptsToConfirm: 1,
      deliveriesToDispatchToday: 1,
      deliveriesHeld: 1,
      itemsBelowReorder: 1,
      countsDue: 1,
    });
    f.asEntityB();
    expect(await f.service.storeDesk()).toEqual({
      receiptsToConfirm: 0,
      deliveriesToDispatchToday: 0,
      deliveriesHeld: 0,
      itemsBelowReorder: 0,
      countsDue: 0,
    });
    const throwingGate = {
      status: async () => {
        throw new Error('gate unavailable');
      },
    };
    const service = new InventoryReportsService(
      f.db,
      f.caller,
      throwingGate as never,
      () => new Date('2026-11-20T04:00:00.000Z'),
    );
    expect((await service.storeDesk()).deliveriesHeld).toBe(0);
  });

  it('the catalogue lists the inventory reports', async () => {
    const reports = new ReportsService(f.db, f.caller as never, {} as never);
    new InventoryReportsModule(reports).onModuleInit();
    f.as('finance');
    const finance = reports.list();
    expect(finance).toHaveLength(9);
    expect(
      finance.every((entry) => entry.group === 'inventory' && entry.groupHeading === 'Inventory'),
    ).toBe(true);
    f.as('sales');
    expect(reports.list()).toHaveLength(0);
    f.as('warehouse');
    const result = await reports.get('stock_valuation', {});
    expect(result.columns.some((column) => column.key === 'valueNpr')).toBe(false);
  });
});
