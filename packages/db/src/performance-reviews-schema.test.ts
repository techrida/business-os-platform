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
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const DRIZZLE: Record<string, PgTable> = {
  'app.performance_review_parts': performanceReviewParts,
  'app.performance_goals': performanceGoals,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    constraints: [
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
      ...config.checks.map((c) => c.name),
    ],
    indexes: config.indexes.map((i) => i.config.name ?? '(unnamed)'),
  };
}

/** The live table: columns, its foreign key, unique and check constraints, and the indexes no constraint owns. */
async function catalogShape(pool: Pool, qualified: string): Promise<Shape> {
  const [schema, table] = qualified.split('.');
  const columns = await pool.query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2`,
    [schema, table],
  );
  const constraints = await pool.query<{ name: string }>(
    `SELECT conname AS name FROM pg_catalog.pg_constraint
      WHERE conrelid = $1::regclass AND contype IN ('f', 'u', 'c')`,
    [qualified],
  );
  const indexes = await pool.query<{ name: string }>(
    `SELECT indexname AS name FROM pg_catalog.pg_indexes i
      WHERE i.schemaname = $1 AND i.tablename = $2
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
                         WHERE c.conindid = format('%I.%I', i.schemaname, i.indexname)::regclass)`,
    [schema, table],
  );
  return {
    columns: columns.rows.map((r) => r.name),
    constraints: constraints.rows.map((r) => r.name),
    indexes: indexes.rows.map((r) => r.name),
  };
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

async function begin(c: PoolClient, scope: Scope): Promise<void> {
  await c.query('BEGIN');
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:performance-reviews-schema-test'],
    ['bos.correlation_id', `performance-reviews-schema-test:${randomUUID()}`],
    ['bos.tenant_id', scope.tenantId],
    ['bos.organization_id', scope.organizationId],
  ]) {
    await c.query('SELECT set_config($1, $2, true)', [key, value]);
  }
}

async function inTx<T>(
  scope: Scope,
  fn: (c: PoolClient) => Promise<T>,
  pool: Pool = owner,
): Promise<T> {
  const c = await pool.connect();
  try {
    await begin(c, scope);
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function insertRow(
  scope: Scope,
  table: string,
  values: Record<string, unknown>,
  pool: Pool = owner,
): Promise<string> {
  const row = { tenant_id: scope.tenantId, organization_id: scope.organizationId, ...values };
  const columns = Object.keys(row);
  const text = `INSERT INTO ${table} (${columns.map((k) => `"${k}"`).join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`;
  const { rows } = await inTx(
    scope,
    (c) => c.query<{ id: string }>(text, Object.values(row)),
    pool,
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`no row inserted into ${table}`);
  return id;
}

interface World {
  scope: Scope;
  userId: string;
  empId: string;
  otherEmpId: string;
  project1Id: string;
  project2Id: string;
  reviewId: string;
}

const SPEC = {
  ratingScale: { min: 1, max: 5, labels: [{ value: 3, label: 'Meets expectations' }] },
  sections: [
    {
      id: 'overall',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        {
          id: 'overall_rating',
          label: 'Overall rating',
          kind: 'rating',
          required: true,
          weight: null,
        },
      ],
    },
  ],
  goalsEnabled: true,
};

async function newWorld(): Promise<World> {
  const scope = await createTenantWithEntity(owner);
  const { userId } = await createStaffUser(owner, scope);
  const empId = await insertRow(scope, 'app.employees', {
    employee_no: `E-${randomUUID().slice(0, 8)}`,
    legal_name: 'Anita Break',
  });
  const otherEmpId = await insertRow(scope, 'app.employees', {
    employee_no: `E-${randomUUID().slice(0, 8)}`,
    legal_name: 'Manny Jer',
  });
  const project1Id = await insertRow(scope, 'app.projects', {
    code: `P1-${randomUUID().slice(0, 6)}`,
    name: 'Project One',
    origin: 'manual',
    type: 'service',
    manual_reason: 'Test project',
    project_manager_user_id: userId,
  });
  const project2Id = await insertRow(scope, 'app.projects', {
    code: `P2-${randomUUID().slice(0, 6)}`,
    name: 'Project Two',
    origin: 'manual',
    type: 'service',
    manual_reason: 'Test project',
    project_manager_user_id: userId,
  });
  const templateId = await insertRow(scope, 'app.performance_templates', {
    name: 'Annual review',
    created_by: userId,
  });
  const versionId = await insertRow(scope, 'app.performance_template_versions', {
    template_id: templateId,
    version_no: 1,
    spec: JSON.stringify(SPEC),
    status: 'published',
    published_by: userId,
    published_at: new Date().toISOString(),
    created_by: userId,
  });
  const cycleId = await insertRow(scope, 'app.performance_cycles', {
    name: 'Annual review 2026',
    period_start: '2026-01-01',
    period_end: '2026-12-31',
    template_version_id: versionId,
    status: 'self_review',
    opened_at: new Date().toISOString(),
    created_by: userId,
  });
  const reviewId = await insertRow(scope, 'app.performance_reviews', {
    cycle_id: cycleId,
    employee_id: empId,
    manager_employee_id: otherEmpId,
  });
  return { scope, userId, empId, otherEmpId, project1Id, project2Id, reviewId };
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
      expect(sorted(drizzleShape(table)), qualified).toEqual(
        sorted(await catalogShape(owner, qualified)),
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
