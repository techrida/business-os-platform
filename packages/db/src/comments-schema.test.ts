// 0850_record_comments (unit C01, US-113), with src/schema/comments.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/comments-schema.test.ts
//
// What must hold:
//   * D1 the Drizzle tables describe the SQL (columns, constraints and indexes by name);
//   * D2 both tables are audited and carry the tenant row rule, and checkTenancy() and checkAudit() find nothing;
//   * D3 a comment keeps its rules: snake_case subject type, removed_at with removed_by, a capped body, and one
//     mention row per person.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set
// per transaction (the tenant row rule needs bos.tenant_id).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { recordCommentMentions, recordComments } from './schema/comments.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0850_record_comments.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = {
  record_comments: recordComments,
  record_comment_mentions: recordCommentMentions,
};

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

const indexColumns = (list: string[]) =>
  list.map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim())).join(',');

function parseSql(text: string): Map<string, Shape> {
  const tables = new Map<string, Shape>();
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape: Shape = { columns: [], constraints: [], indexes: [] };
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" /.exec(line);
      if (constraint) shape.constraints.push(constraint[1] ?? '');
      else {
        const column = /^\s*"(\w+)" /.exec(line);
        if (column) shape.columns.push(column[1] ?? '');
      }
    }
    tables.set(block[1] ?? '', shape);
  }
  for (const m of text.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*)\);$/gm,
  )) {
    const parts = (m[3] ?? '').split(/,(?![^(]*\))/);
    tables.get(m[2] ?? '')?.indexes.push(`${m[1] ?? ''} (${indexColumns(parts)})`);
  }
  return tables;
}

function drizzleShape(table: PgTable): Shape {
  const config = getTableConfig(table);
  return {
    columns: config.columns.map((c) => c.name),
    constraints: [
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
      ...config.checks.map((c) => c.name),
    ],
    indexes: config.indexes.map(
      (i) =>
        `${i.config.name ?? '(unnamed)'} (${i.config.columns
          .map((c) => ('name' in c ? c.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:comments-schema-test'],
      ['bos.correlation_id', `comments-schema-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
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

async function insertComment(
  scope: Scope,
  authorUserId: string,
  fields: { subjectType?: string; body?: string; removedAt?: string | null } = {},
): Promise<string> {
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.record_comments
         (tenant_id, organization_id, subject_type, subject_id, author_user_id, body, removed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        fields.subjectType ?? 'lead',
        randomUUID(),
        authorUserId,
        fields.body ?? 'A note',
        fields.removedAt ?? null,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:comments-schema-test'],
    ['bos.correlation_id', 'comments-schema-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0850_record_comments and src/schema/comments.ts', () => {
  it('the Drizzle tables describe the SQL', () => {
    const parsed = parseSql(SQL_TEXT);
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      // The primary key is inline in the SQL column line and not a named constraint on either side.
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
  });

  it('both tables are audited, scoped and pass checkTenancy and checkAudit', async () => {
    const attached = [...SQL_TEXT.matchAll(/SELECT audit\.attach\('app\.(\w+)'/g)].map((m) => m[1]);
    expect(attached.sort()).toEqual(Object.keys(DRIZZLE).sort());
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(checkAudit(owner)).resolves.toEqual([]);
    const { rows } = await owner.query<{ tablename: string }>(
      `SELECT c.relname AS tablename FROM pg_policy p
         JOIN pg_class c ON c.oid = p.polrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'app' AND p.polname = 'tenant_isolation' AND c.relname = ANY($1)`,
      [Object.keys(DRIZZLE)],
    );
    expect(rows.map((r) => r.tablename).sort()).toEqual(Object.keys(DRIZZLE).sort());
  });

  it('a comment keeps its rules', async () => {
    const scope = await createTenantWithEntity(app);
    const { userId } = await createStaffUser(app, scope);
    await expect(insertComment(scope, userId, { subjectType: 'Lead' })).rejects.toMatchObject({
      constraint: 'record_comments_subject_type_check',
    });
    await expect(
      insertComment(scope, userId, { removedAt: new Date().toISOString() }),
    ).rejects.toMatchObject({ constraint: 'record_comments_removed_check' });
    await expect(insertComment(scope, userId, { body: 'x'.repeat(10_001) })).rejects.toMatchObject(
      { constraint: 'record_comments_body_check' },
    );
    const commentId = await insertComment(scope, userId);
    const mention = (c: PoolClient) =>
      c.query(
        `INSERT INTO app.record_comment_mentions (tenant_id, organization_id, comment_id, user_id)
         VALUES ($1, $2, $3, $4)`,
        [scope.tenantId, scope.organizationId, commentId, userId],
      );
    await inTx(app, scope, mention);
    await expect(inTx(app, scope, mention)).rejects.toMatchObject({
      constraint: 'record_comment_mentions_tenant_comment_user_unique',
    });
  });
});
