// 0460_performance_review_freeze (P7 unit H26).
// Run with: pnpm --filter @bos/db exec vitest run src/performance-review-freeze.test.ts
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;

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
      expected.map((row) => row.functionName),
    );
    expect(functions.rows.map((row) => row.name)).toEqual(
      expected.map((row) => row.functionName),
    );
    expect(
      functions.rows.every((row) => !row.privileges.some((acl) => acl.startsWith('=X'))),
    ).toBe(true);
  });
});
