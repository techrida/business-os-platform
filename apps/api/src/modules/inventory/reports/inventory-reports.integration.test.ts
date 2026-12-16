import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { ON_HAND_SERIAL_STATUSES } from './inventory-report.rules';
import { createInventoryReportFixture, type InventoryReportFixture } from './testing/inventory-report-fixture';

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
    const row = (item: string, warehouse: string) => rows.find((r) => r.item === item && r.warehouse === warehouse);
    expect(row('CAB', 'W1')).toMatchObject({ quantity: '7', valueNpr: '770.00' });
    expect(row('CAB', 'W2')).toMatchObject({ quantity: '5', valueNpr: '550.00' });
    expect(row('INK', 'W1')).toMatchObject({ quantity: '4', valueNpr: '400.00' });
    expect(row('PHN', 'W1')).toMatchObject({ quantity: '1', valueNpr: '500.00' });
    const totals = await withTx(f.db, f.scopeA, { kind: 'user', id: f.users.finance, correlationId: 'inventory-report-test' }, async (tx) => {
      const pool = await tx.execute<{ value: string }>(sql`SELECT COALESCE(sum(value_npr), 0)::text AS value FROM app.stock_item_costs
        WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}`);
      const serials = await tx.execute<{ value: string }>(sql`SELECT COALESCE(sum(cost_npr), 0)::text AS value FROM app.stock_serials
        WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId} AND item_id = ${f.ids.phn}
          AND status = ANY(${[...ON_HAND_SERIAL_STATUSES]})`);
      return { pool: pool.rows[0]?.value, serials: serials.rows[0]?.value };
    }, READ_ONLY);
    expect(table.totals?.valueNpr).toBe(totals.pool);
    expect(totals.serials).toBe('500.00');
  });

  it('valuation as of a past date', async () => {
    f.as('finance');
    const beforeOut = await f.service.table('valuation', { asOf: '2026-11-12' });
    const row = (item: string, warehouse: string) => beforeOut.table.rows.find((r) => r.item === item && r.warehouse === warehouse);
    expect(row('CAB', 'W1')).toMatchObject({ quantity: '10', valueNpr: '1100.00' });
    expect(row('CAB', 'W2')).toMatchObject({ quantity: '5', valueNpr: '550.00' });
    expect(row('PHN', 'W1')).toMatchObject({ quantity: '2', valueNpr: '1000.00' });
    const nov5 = await f.service.table('valuation', { asOf: '2026-11-05' });
    expect(nov5.table.rows.some((r) => r.item === 'CAB' && r.warehouse === 'W2')).toBe(false);
    const futureInPast = await f.service.table('valuation', { asOf: '2026-11-21' });
    expect(futureInPast.table.rows.find((r) => r.item === 'INK')?.quantity).toBe('4');
  });
});
