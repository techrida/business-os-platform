// 0460_performance_review_freeze (P7 unit H26).
// Run with: pnpm --filter @bos/db exec vitest run src/performance-review-freeze.test.ts
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { inFixtureTx, type TenantWithEntity } from './testing/fixtures.js';
import {
  createPerformanceReviewBaseWorld,
  insertScopedRow,
  type PerformanceReviewBaseWorld,
} from './testing/performance-fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;

type Scope = TenantWithEntity;

interface ReviewWorld extends PerformanceReviewBaseWorld {
  selfPartId: string;
  goalId: string;
}

const inTx = <T>(scope: Scope, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inFixtureTx(owner, scope, fn);

const insertRow = (
  scope: Scope,
  table: string,
  values: Record<string, unknown>,
): Promise<string> => insertScopedRow(owner, scope, table, values);

async function probeError(
  scope: Scope,
  action: (client: PoolClient) => Promise<unknown>,
): Promise<unknown> {
  const sentinel = Symbol('no-error');
  try {
    await inTx(scope, async (client) => {
      await action(client);
      throw sentinel;
    });
  } catch (error) {
    return error === sentinel ? undefined : error;
  }
  return undefined;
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
  const base = await createPerformanceReviewBaseWorld(owner);
  const selfPartId = await insertRow(base.scope, 'app.performance_review_parts', {
    review_id: base.reviewId,
    part_kind: 'self',
    author_employee_id: base.employeeId,
    status: 'submitted',
    submitted_at: new Date().toISOString(),
    answers: JSON.stringify({ overall_rating: { rating: 3, text: null } }),
  });
  const goalId = await insertRow(base.scope, 'app.performance_goals', {
    review_id: base.reviewId,
    title: 'Ship the intake form',
  });
  return { ...base, selfPartId, goalId };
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
    expect(functions.rows.map((row) => row.name)).toEqual(expected.map((row) => row.functionName));
    expect(functions.rows.every((row) => !row.privileges.some((acl) => acl.startsWith('=X')))).toBe(
      true,
    );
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
        [world.scope.tenantId, world.scope.organizationId, world.reviewId, world.otherEmployeeId],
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
