// 0460_performance_review_freeze (P7 unit H26).
// Run with: pnpm --filter @bos/db exec vitest run src/performance-review-freeze.test.ts
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

interface ReviewWorld {
  scope: Scope;
  userId: string;
  employeeId: string;
  otherEmployeeId: string;
  cycleId: string;
  reviewId: string;
  selfPartId: string;
  goalId: string;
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

async function begin(client: PoolClient, scope: Scope): Promise<void> {
  await client.query('BEGIN');
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:performance-review-freeze-test'],
    ['bos.correlation_id', `performance-review-freeze-test:${randomUUID()}`],
    ['bos.tenant_id', scope.tenantId],
    ['bos.organization_id', scope.organizationId],
  ]) {
    await client.query('SELECT set_config($1, $2, true)', [key, value]);
  }
}

async function inTx<T>(scope: Scope, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await owner.connect();
  try {
    await begin(client, scope);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function insertRow(
  scope: Scope,
  table: string,
  values: Record<string, unknown>,
): Promise<string> {
  const row = { tenant_id: scope.tenantId, organization_id: scope.organizationId, ...values };
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.map((key) => `"${key}"`).join(', ')})
    VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING id`;
  const { rows } = await inTx(scope, (client) =>
    client.query<{ id: string }>(sql, Object.values(row)),
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`no row inserted into ${table}`);
  return id;
}

async function probeError(
  scope: Scope,
  action: (client: PoolClient) => Promise<unknown>,
): Promise<unknown> {
  const client = await owner.connect();
  try {
    await begin(client, scope);
    let error: unknown;
    try {
      await action(client);
    } catch (caught) {
      error = caught;
    }
    await client.query('ROLLBACK');
    return error;
  } finally {
    client.release();
  }
}

async function expectGuardError(
  world: ReviewWorld,
  constraint: string,
  action: (client: PoolClient) => Promise<unknown>,
): Promise<void> {
  const error = await probeError(world.scope, action);
  expect(error).toMatchObject({ code: '23514', constraint });
}

async function createReviewWorld(): Promise<ReviewWorld> {
  const scope = await createTenantWithEntity(owner);
  const { userId } = await createStaffUser(owner, scope);
  const employeeId = await insertRow(scope, 'app.employees', {
    employee_no: `E-${randomUUID().slice(0, 8)}`,
    legal_name: 'Anita Break',
  });
  const otherEmployeeId = await insertRow(scope, 'app.employees', {
    employee_no: `E-${randomUUID().slice(0, 8)}`,
    legal_name: 'Manny Jer',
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
    employee_id: employeeId,
    manager_employee_id: otherEmployeeId,
  });
  const selfPartId = await insertRow(scope, 'app.performance_review_parts', {
    review_id: reviewId,
    part_kind: 'self',
    author_employee_id: employeeId,
    status: 'submitted',
    submitted_at: new Date().toISOString(),
    answers: JSON.stringify({ overall_rating: { rating: 3, text: null } }),
  });
  const goalId = await insertRow(scope, 'app.performance_goals', {
    review_id: reviewId,
    title: 'Ship the intake form',
  });
  return {
    scope,
    userId,
    employeeId,
    otherEmployeeId,
    cycleId,
    reviewId,
    selfPartId,
    goalId,
  };
}

async function finaliseReview(world: ReviewWorld): Promise<void> {
  await inTx(world.scope, (client) =>
    client.query(
      `UPDATE app.performance_reviews
          SET status = 'finalised', finalised_at = now(), content_sha256 = repeat('a', 64)
        WHERE id = $1`,
      [world.reviewId],
    ),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
});

afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
});

describe('performance review finalise guards (0460)', () => {
  it('D1 the three guard triggers exist and are closed to PUBLIC', async () => {
    const expected = [
      {
        tableName: 'performance_goals',
        triggerName: 'performance_goals_guard',
        functionName: 'performance_goals_guard',
        enabled: 'O',
      },
      {
        tableName: 'performance_review_parts',
        triggerName: 'performance_review_parts_guard',
        functionName: 'performance_review_parts_guard',
        enabled: 'O',
      },
      {
        tableName: 'performance_reviews',
        triggerName: 'performance_reviews_guard',
        functionName: 'performance_reviews_guard',
        enabled: 'O',
      },
    ];
    const triggers = await owner.query<{
      tableName: string;
      triggerName: string;
      functionName: string;
      enabled: string;
    }>(
      `SELECT c.relname AS "tableName", t.tgname AS "triggerName",
              p.proname AS "functionName", t.tgenabled AS "enabled"
         FROM pg_catalog.pg_trigger t
         JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
        WHERE n.nspname = 'app'
          AND c.relname = ANY($1::text[])
          AND t.tgname = ANY($2::text[])
          AND NOT t.tgisinternal
        ORDER BY c.relname`,
      [expected.map((row) => row.tableName), expected.map((row) => row.triggerName)],
    );
    expect(triggers.rows).toEqual(expected);

    const functions = await owner.query<{
      name: string;
      privileges: string[];
    }>(
      `SELECT p.proname AS "name",
              COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))::text[] AS "privileges"
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app'
          AND p.proname = ANY($1::text[])
          AND p.pronargs = 0
        ORDER BY p.proname`,
      [expected.map((row) => row.functionName)],
    );
    expect(functions.rows.map((row) => row.name)).toEqual(
      expected.map((row) => row.functionName),
    );
    expect(
      functions.rows.every((row) => !row.privileges.some((acl) => acl.startsWith('=X'))),
    ).toBe(true);
  });

  it('D2 a finalised review refuses every change', async () => {
    const world = await createReviewWorld();
    await finaliseReview(world);

    await expectGuardError(world, 'performance_reviews_finalised_check', (client) =>
      client.query(
        'UPDATE app.performance_reviews SET acknowledgement_comment = $2 WHERE id = $1',
        [world.reviewId, 'Acknowledged with a comment'],
      ),
    );
    await expectGuardError(world, 'performance_reviews_finalised_check', (client) =>
      client.query('DELETE FROM app.performance_reviews WHERE id = $1', [world.reviewId]),
    );

    await expectGuardError(world, 'performance_review_parts_finalised_check', (client) =>
      client.query('UPDATE app.performance_review_parts SET answers = $2 WHERE id = $1', [
        world.selfPartId,
        JSON.stringify({ overall_rating: { rating: 4, text: null } }),
      ]),
    );
    await expectGuardError(world, 'performance_review_parts_finalised_check', (client) =>
      client.query('DELETE FROM app.performance_review_parts WHERE id = $1', [world.selfPartId]),
    );
    await expectGuardError(world, 'performance_review_parts_finalised_check', (client) =>
      client.query(
        `INSERT INTO app.performance_review_parts
           (tenant_id, organization_id, review_id, part_kind, author_employee_id)
         VALUES ($1, $2, $3, 'manager', $4)`,
        [
          world.scope.tenantId,
          world.scope.organizationId,
          world.reviewId,
          world.otherEmployeeId,
        ],
      ),
    );

    await expectGuardError(world, 'performance_goals_finalised_check', (client) =>
      client.query(
        `INSERT INTO app.performance_goals (tenant_id, organization_id, review_id, title)
         VALUES ($1, $2, $3, $4)`,
        [world.scope.tenantId, world.scope.organizationId, world.reviewId, 'New goal'],
      ),
    );
    await expectGuardError(world, 'performance_goals_finalised_check', (client) =>
      client.query('UPDATE app.performance_goals SET title = $2 WHERE id = $1', [
        world.goalId,
        'Renamed goal',
      ]),
    );
    await expectGuardError(world, 'performance_goals_finalised_check', (client) =>
      client.query('DELETE FROM app.performance_goals WHERE id = $1', [world.goalId]),
    );
  });

  it('D3 only the addendum and the purge pass the frozen parts guard', async () => {
    const world = await createReviewWorld();
    await finaliseReview(world);

    const addendumId = await insertRow(world.scope, 'app.performance_review_parts', {
      review_id: world.reviewId,
      part_kind: 'addendum',
      author_employee_id: world.otherEmployeeId,
      status: 'draft',
      answers: JSON.stringify({}),
    });
    await inTx(world.scope, (client) =>
      client.query('UPDATE app.performance_review_parts SET answers = $2 WHERE id = $1', [
        addendumId,
        JSON.stringify({ overall_rating: { rating: 4, text: null } }),
      ]),
    );
    await inTx(world.scope, (client) =>
      client.query(
        `UPDATE app.performance_review_parts
            SET status = 'submitted', submitted_at = now()
          WHERE id = $1`,
        [addendumId],
      ),
    );
    await expectGuardError(world, 'performance_review_parts_finalised_check', (client) =>
      client.query('UPDATE app.performance_review_parts SET answers = $2 WHERE id = $1', [
        addendumId,
        JSON.stringify({ overall_rating: { rating: 5, text: null } }),
      ]),
    );

    const { rows: beforePurge } = await owner.query<{ version: number }>(
      'SELECT version FROM app.performance_review_parts WHERE id = $1',
      [world.selfPartId],
    );
    const originalVersion = beforePurge[0]?.version;
    expect(originalVersion).toBeTypeOf('number');
    await inTx(world.scope, (client) =>
      client.query(
        `UPDATE app.performance_review_parts
            SET answers = NULL, answers_purged_at = now(), updated_at = now()
          WHERE id = $1`,
        [world.selfPartId],
      ),
    );
    const { rows: purged } = await owner.query<{
      answers: Record<string, unknown> | null;
      answers_purged_at: Date | null;
      version: number;
    }>(
      `SELECT answers, answers_purged_at, version
         FROM app.performance_review_parts
        WHERE id = $1`,
      [world.selfPartId],
    );
    expect(purged[0]?.answers).toBeNull();
    expect(purged[0]?.answers_purged_at).not.toBeNull();
    expect(purged[0]?.version).toBe(originalVersion);
    await expectGuardError(world, 'performance_review_parts_finalised_check', (client) =>
      client.query(
        `UPDATE app.performance_review_parts
            SET answers = NULL, answers_purged_at = now(), updated_at = now(), version = version + 1
          WHERE id = $1`,
        [world.selfPartId],
      ),
    );
    await expectGuardError(world, 'performance_review_parts_finalised_check', (client) =>
      client.query(
        'UPDATE app.performance_review_parts SET answers_purged_at = now() WHERE id = $1',
        [addendumId],
      ),
    );

    const secondReviewId = await insertRow(world.scope, 'app.performance_reviews', {
      cycle_id: world.cycleId,
      employee_id: world.otherEmployeeId,
      manager_employee_id: world.employeeId,
    });
    const secondGoalId = await insertRow(world.scope, 'app.performance_goals', {
      review_id: secondReviewId,
      title: 'Open review goal',
    });
    const updatedGoal = await inTx(world.scope, (client) =>
      client.query<{ title: string }>(
        'UPDATE app.performance_goals SET title = $2 WHERE id = $1 RETURNING title',
        [secondGoalId, 'Updated open review goal'],
      ),
    );
    expect(updatedGoal.rows[0]?.title).toBe('Updated open review goal');
  });
});
