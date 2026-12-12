import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { Db } from '../../platform/db/db.module';
import { reportsFixture } from './test/c05.fixture';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });
let testDb: TestDatabase;
let pool: Pool;
let ownerPool: Pool;
let db: Db;
beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: pool });
});
afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

import { ReportTileDtoSchema } from '@bos/contracts';
import { PIPELINE_REPORT } from './definitions/pipeline';
import { kathmanduDay } from '../receivables/receivables.rules';
async function deal(w: Awaited<ReturnType<typeof reportsFixture>>, owner: string, value: string) {
  await w.seed(
    sql`INSERT INTO app.opportunities (tenant_id,organization_id,number,name,customer_id,owner_user_id,stage,value,currency) VALUES (${w.scope.tenantId},${w.scope.organizationId},${`D-${randomUUID()}`},'Deal',${w.customer},${owner},'qualified',${value},'NPR')`,
  );
}
it('a founder sees six tiles', async () => {
  const w = await reportsFixture(db, pool);
  w.service.registerReport({ ...PIPELINE_REPORT, key: 'approval_aging' });
  const tiles = ReportTileDtoSchema.array().parse(await w.service.listTiles());
  expect(tiles.map((t) => t.key)).toEqual([
    'open_pipeline',
    'invoiced_this_month',
    'collected_this_month',
    'overdue_receivables',
    'approvals_waiting',
    'active_projects',
  ]);
  for (const t of tiles) expect(t.values).toEqual([{ currency: null, value: '0' }]);
});
it('a salesperson sees the pipeline tile with their own deals only', async () => {
  const w = await reportsFixture(db, pool);
  await deal(w, w.user, '1000.00');
  await deal(w, w.other, '2000.00');
  w.as('sales');
  expect((await w.service.listTiles()).map((t) => ({ key: t.key, values: t.values }))).toEqual([
    { key: 'open_pipeline', values: [{ currency: 'NPR', value: '1000.00' }] },
  ]);
});
it('tiles follow the reports a role holds', async () => {
  const w = await reportsFixture(db, pool);
  w.as('finance');
  const tiles = await w.service.listTiles();
  const keys = w.service.list().map((i) => i.key);
  for (const t of tiles) expect(keys).toContain(t.reportKey);
  w.principal.grants.delete('reports.commercial.read');
  expect((await w.service.listTiles()).map((t) => t.key)).not.toContain('open_pipeline');
  w.as('founder');
  expect((await w.service.listTiles()).map((t) => t.key)).not.toContain('approvals_waiting');
  w.principal.status = 'inactive';
  expect(await w.service.listTiles()).toEqual([]);
});
it('overdue receivables use document date when no due date exists and keep currencies apart', async () => {
  const w = await reportsFixture(db, pool);
  const today = kathmanduDay(new Date());
  for (const [currency, amount, due] of [
    ['NPR', '30.00', null],
    ['USD', '4.00', null],
    ['NPR', '90.00', today],
  ] as const) {
    await w.seed(
      sql`INSERT INTO app.open_items (tenant_id,organization_id,side,direction,customer_party_id,source_type,source_id,currency,amount,amount_npr,fx_rate,fx_source,fx_date,document_date,due_date) VALUES (${w.scope.tenantId},${w.scope.organizationId},'receivable','debit',${w.customer},'tax_invoice',${randomUUID()},${currency},${amount},${amount},1,${currency === 'NPR' ? null : 'test'},${currency === 'NPR' ? null : '2020-01-01'},'2020-01-01',${due})`,
    );
  }
  const tile = (await w.service.listTiles()).find((t) => t.key === 'overdue_receivables');
  expect(tile!.values).toEqual([
    { currency: 'NPR', value: '30.00' },
    { currency: 'USD', value: '4.00' },
  ]);
  const foreign = await reportsFixture(db, pool);
  expect(
    (await foreign.service.listTiles()).find((t) => t.key === 'overdue_receivables')!.values,
  ).toEqual([{ currency: null, value: '0' }]);
});
it('tile registration rejects invalid and duplicate keys', async () => {
  const w = await reportsFixture(db, pool);
  const tile = {
    key: 'Bad',
    label: 'Bad',
    reportKey: 'pipeline',
    order: 1,
    value: () => Promise.resolve([]),
  };
  expect(() => w.service.registerTile(tile)).toThrow('not snake_case');
  expect(() => w.service.registerTile({ ...tile, key: 'open_pipeline' })).toThrow(
    'registered twice',
  );
});

it('tile values run sequentially in one unlocked transaction and unknown reports stay hidden', async () => {
  const w = await reportsFixture(db, pool);
  const calls: string[] = [];
  const transactions: string[] = [];
  for (const key of ['zz_custom', 'aa_custom'])
    w.service.registerTile({
      key,
      label: key,
      reportKey: 'pipeline',
      order: 1,
      async value(tx) {
        calls.push(key);
        // READ_ONLY skips the eager audit lock; it does not SET TRANSACTION READ ONLY.
        const row = await tx.execute<{
          identity: string;
          tenant: string;
          entity: string;
          locked: boolean;
        }>(
          sql`SELECT pg_backend_pid()::text || ':' || txid_current()::text AS identity,
              current_setting('bos.tenant_id') AS tenant, current_setting('bos.organization_id') AS entity,
              EXISTS (SELECT 1 FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'advisory') AS locked`,
        );
        expect(row.rows[0]).toMatchObject({
          tenant: w.scope.tenantId,
          entity: w.scope.organizationId,
          locked: false,
        });
        transactions.push(row.rows[0]!.identity);
        expect(calls.at(-1)).toBe(key);
        return [{ currency: null, value: '1' }];
      },
    });
  w.service.registerTile({
    key: 'unregistered_report',
    label: 'Hidden',
    reportKey: 'absent_report',
    order: 0,
    value() {
      throw new Error('unregistered report must not be read');
    },
  });
  const keys = (await w.service.listTiles()).map((t) => t.key);
  expect(keys.slice(0, 2)).toEqual(['aa_custom', 'zz_custom']);
  expect(keys).not.toContain('unregistered_report');
  expect(calls).toEqual(['aa_custom', 'zz_custom']);
  expect(new Set(transactions).size).toBe(1);
});
