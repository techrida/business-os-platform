// 0445_performance_review_parts (P7 unit H25), with src/schema/performance-reviews.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/performance-reviews-schema.test.ts
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { performanceGoals, performanceReviewParts } from './schema/performance-reviews.js';
import {
  catalogShape,
  drizzleCatalogShape,
  sortedCatalogShape,
} from './testing/catalog-shape.js';
import { inFixtureTx, type TenantWithEntity } from './testing/fixtures.js';
import {
  createPerformanceReviewBaseWorld,
  insertScopedRow,
} from './testing/performance-fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const DRIZZLE: Record<string, PgTable> = {
  'app.performance_review_parts': performanceReviewParts,
  'app.performance_goals': performanceGoals,
};

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

type Scope = TenantWithEntity;

const inTx = <T>(
  scope: Scope,
  fn: (c: PoolClient) => Promise<T>,
  pool: Pool = owner,
): Promise<T> => inFixtureTx(pool, scope, fn);

const insertRow = (
  scope: Scope,
  table: string,
  values: Record<string, unknown>,
  pool: Pool = owner,
): Promise<string> => insertScopedRow(pool, scope, table, values);

interface World {
  scope: Scope;
  userId: string;
  empId: string;
  otherEmpId: string;
  project1Id: string;
  project2Id: string;
  reviewId: string;
}

async function newWorld(): Promise<World> {
  const base = await createPerformanceReviewBaseWorld(owner);
  const project1Id = await insertRow(base.scope, 'app.projects', {
    code: `P1-${randomUUID().slice(0, 6)}`,
    name: 'Project One',
    origin: 'manual',
    type: 'service',
    manual_reason: 'Test project',
    project_manager_user_id: base.userId,
  });
  const project2Id = await insertRow(base.scope, 'app.projects', {
    code: `P2-${randomUUID().slice(0, 6)}`,
    name: 'Project Two',
    origin: 'manual',
    type: 'service',
    manual_reason: 'Test project',
    project_manager_user_id: base.userId,
  });
  return {
    scope: base.scope,
    userId: base.userId,
    empId: base.employeeId,
    otherEmpId: base.otherEmployeeId,
    project1Id,
    project2Id,
    reviewId: base.reviewId,
  };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('performance review tables (0445)', () => {
  it('D1 the Drizzle tables describe the SQL of 0445', async () => {
    const sqlText = readFileSync(
      new URL('../migrations/0445_performance_review_parts.sql', import.meta.url),
      'utf8',
    );
    const created = [...sqlText.matchAll(/CREATE TABLE "app"\."(\w+)"/g)].map(
      (m) => `app.${m[1] ?? ''}`,
    );
    expect(created.sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [qualified, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, qualified).toBe('app');
      expect(sortedCatalogShape(drizzleCatalogShape(table)), qualified).toEqual(
        sortedCatalogShape(await catalogShape(owner, qualified)),
      );
    }
  });

  it('D2 checkTenancy, checkAudit and checkRls find nothing', async () => {
    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const rls = await checkRls(owner);
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('D3 parts and goals keep their rules', async () => {
    const w = await newWorld();
    const part = (values: Record<string, unknown>) =>
      insertRow(w.scope, 'app.performance_review_parts', {
        review_id: w.reviewId,
        author_employee_id: w.empId,
        ...values,
      });

    await expect(part({ part_kind: 'other' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'performance_review_parts_part_kind_check',
    });
    await expect(part({ part_kind: 'pm_feedback' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'performance_review_parts_project_check',
    });
    await expect(part({ part_kind: 'self', project_id: w.project1Id })).rejects.toMatchObject({
      code: '23514',
      constraint: 'performance_review_parts_project_check',
    });
    await expect(part({ part_kind: 'self', status: 'submitted' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'performance_review_parts_submitted_check',
    });

    await part({ part_kind: 'self' });
    await expect(part({ part_kind: 'self' })).rejects.toMatchObject({
      code: '23505',
      constraint: 'performance_review_parts_author_unique',
    });

    await expect(
      part({ part_kind: 'addendum', author_employee_id: w.otherEmpId }),
    ).resolves.toBeTypeOf('string');
    await expect(
      part({ part_kind: 'addendum', author_employee_id: w.otherEmpId }),
    ).resolves.toBeTypeOf('string');

    await expect(
      part({
        part_kind: 'pm_feedback',
        author_employee_id: w.otherEmpId,
        project_id: w.project1Id,
      }),
    ).resolves.toBeTypeOf('string');
    await expect(
      part({
        part_kind: 'pm_feedback',
        author_employee_id: w.otherEmpId,
        project_id: w.project2Id,
      }),
    ).resolves.toBeTypeOf('string');

    const goal = (values: Record<string, unknown>) =>
      insertRow(w.scope, 'app.performance_goals', {
        review_id: w.reviewId,
        title: 'Ship intake form',
        ...values,
      });

    await expect(goal({ weight: 101 })).rejects.toMatchObject({
      code: '23514',
      constraint: 'performance_goals_weight_check',
    });
    await expect(goal({ title: '  ' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'performance_goals_title_check',
    });
  });

  it('D4 the audit trail never holds answers', async () => {
    const w = await newWorld();
    const partId = await insertRow(w.scope, 'app.performance_review_parts', {
      review_id: w.reviewId,
      part_kind: 'self',
      author_employee_id: w.empId,
      answers: JSON.stringify({ highlights: { rating: null, text: 'secret' } }),
    });
    await inTx(w.scope, (c) =>
      c.query(`UPDATE app.performance_review_parts SET answers = $2 WHERE id = $1`, [
        partId,
        JSON.stringify({ highlights: { rating: null, text: 'secret-two' } }),
      ]),
    );

    const { rows } = await owner.query<{
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    }>(
      `SELECT before, after FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'performance_review_parts' AND entity_id = $2`,
      [w.scope.tenantId, partId],
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      if (row.before !== null) expect(row.before).not.toHaveProperty('answers');
      if (row.after !== null) expect(row.after).not.toHaveProperty('answers');
      expect(JSON.stringify(row)).not.toContain('secret');
    }
  });
});
