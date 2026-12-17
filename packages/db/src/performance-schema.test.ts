// 0430_performance_templates_cycles (P7 unit H24), with src/schema/performance.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/performance-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL of 0430 (columns, constraint names, index names), and the guard trigger
//     exists; checkTenancy(), checkAudit() and checkRls() find nothing on the migrated schema;
//   * a published template version is never changed or deleted, also by the owner;
//   * an active template name is unique per entity (case and spaces ignored), a period never ends before it starts,
//     a closed cycle has its close time, an employee has one review per cycle, and a cycle's participants go with it.
// Setup mirrors people-structure-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set
// per transaction.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  performanceCycleParticipants,
  performanceCycles,
  performanceReviews,
  performanceTemplates,
  performanceTemplateVersions,
} from './schema/performance.js';
import {
  catalogShape,
  drizzleCatalogShape,
  sortedCatalogShape,
} from './testing/catalog-shape.js';
import {
  createStaffUser,
  createTenantWithEntity,
  inFixtureTx,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { insertScopedRow, PERFORMANCE_TEST_SPEC } from './testing/performance-fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0430_performance_templates_cycles.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  'app.performance_templates': performanceTemplates,
  'app.performance_template_versions': performanceTemplateVersions,
  'app.performance_cycles': performanceCycles,
  'app.performance_cycle_participants': performanceCycleParticipants,
  'app.performance_reviews': performanceReviews,
};

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

type Scope = TenantWithEntity;

/** Runs fn in one transaction on `pool` (the app pool unless named). */
const inTx = <T>(
  scope: Scope,
  fn: (c: PoolClient) => Promise<T>,
  pool: Pool = app,
): Promise<T> => inFixtureTx(pool, scope, fn);

const insertRow = (
  scope: Scope,
  table: string,
  values: Record<string, unknown>,
): Promise<string> => insertScopedRow(app, scope, table, values);

interface World {
  scope: Scope;
  userId: string;
}

async function newWorld(): Promise<World> {
  const scope = await createTenantWithEntity(app);
  const userId = (await createStaffUser(app, scope)).userId;
  return { scope, userId };
}

const insertEmployee = (w: World) =>
  insertRow(w.scope, 'app.employees', {
    employee_no: `E-${randomUUID().slice(0, 8)}`,
    legal_name: 'Rich Moneyworth',
  });

const insertTemplate = (w: World, name = 'Annual review') =>
  insertRow(w.scope, 'app.performance_templates', { name, created_by: w.userId });

const insertVersion = (w: World, templateId: string, versionNo = 1) =>
  insertRow(w.scope, 'app.performance_template_versions', {
    template_id: templateId,
    version_no: versionNo,
    spec: JSON.stringify(PERFORMANCE_TEST_SPEC),
    created_by: w.userId,
  });

const insertCycle = (w: World, versionId: string, values: Record<string, unknown> = {}) =>
  insertRow(w.scope, 'app.performance_cycles', {
    name: '2026 annual',
    period_start: '2026-01-01',
    period_end: '2026-12-31',
    template_version_id: versionId,
    created_by: w.userId,
    ...values,
  });

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('performance tables (0430)', () => {
  it('D1 the Drizzle tables describe the SQL of 0430', async () => {
    const created = [...SQL_TEXT.matchAll(/CREATE TABLE "app"\."(\w+)"/g)].map(
      (m) => `app.${m[1] ?? ''}`,
    );
    expect(created.sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [qualified, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, qualified).toBe('app');
      expect(sortedCatalogShape(drizzleCatalogShape(table)), qualified).toEqual(
        sortedCatalogShape(await catalogShape(owner, qualified)),
      );
    }
    const { rows } = await owner.query<{ tgname: string }>(
      `SELECT tgname FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'app.performance_template_versions'::regclass AND NOT tgisinternal`,
    );
    expect(rows.map((r) => r.tgname)).toContain('performance_template_versions_guard');
  });
  it('D2 checkTenancy, checkAudit and checkRls find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('D3 a published version cannot be changed or deleted', async () => {
    const w = await newWorld();
    const versionId = await insertVersion(w, await insertTemplate(w));
    const update = (c: PoolClient) =>
      c.query(`UPDATE app.performance_template_versions SET spec = $2 WHERE id = $1`, [
        versionId,
        JSON.stringify({ ...SPEC, goalsEnabled: false }),
      ]);
    await expect(inTx(w.scope, update)).resolves.toBeDefined();
    await expect(
      inTx(w.scope, (c) =>
        c.query(
          `UPDATE app.performance_template_versions
              SET status = 'published', published_at = now(), published_by = $2 WHERE id = $1`,
          [versionId, w.userId],
        ),
      ),
    ).resolves.toBeDefined();
    const immutable = {
      code: '23514',
      constraint: 'performance_template_versions_immutable_check',
    };
    await expect(inTx(w.scope, update)).rejects.toMatchObject(immutable);
    await expect(
      inTx(w.scope, (c) =>
        c.query(`DELETE FROM app.performance_template_versions WHERE id = $1`, [versionId]),
      ),
    ).rejects.toMatchObject(immutable);
    await expect(inTx(w.scope, update, owner)).rejects.toMatchObject(immutable);
    const { rows } = await owner.query<{ allowed: boolean }>(
      `SELECT has_function_privilege('public', 'app.performance_template_versions_guard()', 'execute') AS allowed`,
    );
    expect(rows[0]?.allowed).toBe(false);
  });

  it('D4 names, dates and review keys', async () => {
    const w = await newWorld();
    const first = await insertTemplate(w, ' Annual ');
    await expect(insertTemplate(w, 'annual')).rejects.toMatchObject({
      code: '23505',
      constraint: 'performance_templates_tenant_org_active_name_unique',
    });
    await inTx(w.scope, (c) =>
      c.query(`UPDATE app.performance_templates SET status = 'retired' WHERE id = $1`, [first]),
    );
    const templateId = await insertTemplate(w, 'annual');
    const versionId = await insertVersion(w, templateId);
    await expect(insertCycle(w, versionId, { period_end: '2025-12-31' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'performance_cycles_dates_check',
    });
    await expect(insertCycle(w, versionId, { status: 'closed' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'performance_cycles_closed_check',
    });
    const cycleId = await insertCycle(w, versionId);
    const employeeId = await insertEmployee(w);
    const review = () =>
      insertRow(w.scope, 'app.performance_reviews', { cycle_id: cycleId, employee_id: employeeId });
    await review();
    await expect(review()).rejects.toMatchObject({
      code: '23505',
      constraint: 'performance_reviews_tenant_org_cycle_employee_unique',
    });

    const other = await insertCycle(w, versionId, { name: 'With participants' });
    await insertRow(w.scope, 'app.performance_cycle_participants', {
      cycle_id: other,
      employee_id: employeeId,
      added_by: w.userId,
    });
    await inTx(
      w.scope,
      (c) => c.query(`DELETE FROM app.performance_cycles WHERE id = $1`, [other]),
      owner,
    );
    const { rows } = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.performance_cycle_participants WHERE cycle_id = $1`,
      [other],
    );
    expect(rows[0]?.n).toBe(0);
  });
});
