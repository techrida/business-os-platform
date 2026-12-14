// D1: migration 0575 and gl-runs.ts must describe the same columns, keys, checks and indexes.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { postingRuns } from './schema/gl-runs.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL = readFileSync(new URL('../migrations/0575_posting_runs.sql', import.meta.url), 'utf8');
const cols = (value: string) => value.replaceAll('"', '').replaceAll(' ', '');

type Shape = {
  columns: string[];
  foreignKeys: string[];
  unique: string[];
  checks: string[];
  indexes: string[];
};

const sorted = (shape: Shape): Shape => ({
  columns: [...shape.columns].sort(),
  foreignKeys: [...shape.foreignKeys].sort(),
  unique: [...shape.unique].sort(),
  checks: [...shape.checks].sort(),
  indexes: [...shape.indexes].sort(),
});

function migrationShape(): Shape {
  const table = /CREATE TABLE "app"\."posting_runs" \(\n([\s\S]*?)\n\);/.exec(SQL);
  if (!table) throw new Error('0575 has no posting_runs table');

  const columns: string[] = [];
  const foreignKeys: string[] = [];
  const unique: string[] = [];
  const checks: string[] = [];
  const indexes: string[] = [];

  for (const line of (table[1] ?? '').split('\n')) {
    const column = /^\s*"(\w+)" /.exec(line);
    if (column) columns.push(column[1] ?? '');

    const constraint = /^\s*CONSTRAINT "(\w+)" (.*?),?$/.exec(line);
    if (!constraint) continue;
    const [, name = '', definition = ''] = constraint;
    if (definition.startsWith('FOREIGN KEY')) {
      const fk = /^FOREIGN KEY \(([^)]*)\) REFERENCES "app"\."(\w+)"\(([^)]*)\)/.exec(
        definition,
      );
      if (!fk) throw new Error(`unparsed foreign key ${name}: ${definition}`);
      foreignKeys.push(`${name} (${cols(fk[1] ?? '')}) -> ${fk[2]}(${cols(fk[3] ?? '')})`);
    } else if (definition.startsWith('UNIQUE')) {
      const key = /^UNIQUE\(([^)]*)\)/.exec(definition);
      if (!key) throw new Error(`unparsed unique key ${name}: ${definition}`);
      unique.push(`${name} (${cols(key[1] ?? '')})`);
    } else if (definition.startsWith('CHECK')) {
      checks.push(name);
    } else {
      throw new Error(`unknown constraint ${name}: ${definition}`);
    }
  }

  for (const index of SQL.matchAll(
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."posting_runs" USING btree \(([^)]*)\)/g,
  )) {
    indexes.push(`${index[1]} (${(index[2] ?? '').replaceAll('"', '').replaceAll(' ', '')})`);
  }

  return { columns, foreignKeys, unique, checks, indexes };
}

function drizzleShape(): Shape {
  const config = getTableConfig(postingRuns);
  return {
    columns: config.columns.map((column) => column.name),
    foreignKeys: config.foreignKeys.map((fk) => {
      const ref = fk.reference();
      const own = ref.columns.map((column) => column.name).join(',');
      const parent = getTableConfig(ref.foreignTable).name;
      const theirs = ref.foreignColumns.map((column) => column.name).join(',');
      return `${fk.getName()} (${own}) -> ${parent}(${theirs})`;
    }),
    unique: config.uniqueConstraints.map(
      (constraint) =>
        `${constraint.getName()} (${constraint.columns.map((column) => column.name).join(',')})`,
    ),
    checks: config.checks.map((constraint) => constraint.name),
    indexes: config.indexes.map(
      (index) =>
        `${index.config.name} (${index.config.columns
          .map((column) => ('name' in column ? column.name : '(sql)'))
          .join(',')})`,
    ),
  };
}

describe('0575_posting_runs and src/schema/gl-runs.ts', () => {
  it('0575 and gl-runs.ts declare the same columns, keys, checks and indexes', () => {
    expect(getTableConfig(postingRuns).schema).toBe('app');
    expect(getTableConfig(postingRuns).name).toBe('posting_runs');
    expect(sorted(drizzleShape())).toEqual(sorted(migrationShape()));
    expect(SQL).toMatch(
      /CREATE UNIQUE INDEX "posting_runs_tenant_org_running_unique"[^\n]+WHERE "status" = 'running'/,
    );
    expect(SQL).toContain("SELECT audit.attach('app.posting_runs');");
    expect(SQL).toContain("SELECT app.enable_tenant_rls('app.posting_runs');");
  });
});

interface Scope {
  tenantId: string;
  organizationId: string;
  userId: string;
}

let testDb: TestDatabase;
let app: Pool;
let rlsApp: Pool;

async function inTx<T>(pool: Pool, scope: Scope, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:posting-runs-test'],
      ['bos.correlation_id', `posting-runs-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ]) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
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

async function newScope(): Promise<Scope> {
  const entity = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, {
    tenantId: entity.tenantId,
    organizationId: entity.organizationId,
    idpOrgId: entity.idpOrgId,
  });
  return { tenantId: entity.tenantId, organizationId: entity.organizationId, userId };
}

async function insertEntity(scope: Scope): Promise<string> {
  const id = randomUUID();
  const code = `E${id.replaceAll('-', '').slice(0, 10)}`;
  await inTx(app, scope, (client) =>
    client.query(
      `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
       VALUES ($1, $2, $1, $3, $3, $3, false)`,
      [id, scope.tenantId, code],
    ),
  );
  return id;
}

async function insertRun(
  scope: Scope,
  options: { status?: string; finishedAt?: Date | null; generation?: number } = {},
): Promise<string> {
  return inTx(app, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.posting_runs (tenant_id, organization_id, kind, generation, status, started_by, finished_at)
       VALUES ($1, $2, 'rebuild', $3, $4, $5, $6)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        options.generation ?? 1,
        options.status ?? 'running',
        scope.userId,
        options.finishedAt ?? null,
      ],
    );
    return rows[0]?.id ?? '';
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  rlsApp = new Pool({ connectionString: testDb.appUrl, max: 1 });
});

afterAll(async () => {
  await app?.end();
  await rlsApp?.end();
  await testDb?.drop();
});

describe('posting_runs on a migrated database', () => {
  it('one running run per entity', async () => {
    const a = await newScope();
    const firstId = await insertRun(a);

    await expect(insertRun(a)).rejects.toMatchObject({
      code: '23505',
      constraint: 'posting_runs_tenant_org_running_unique',
    });

    const anotherEntity = { ...a, organizationId: await insertEntity(a) };
    await expect(insertRun(anotherEntity)).resolves.toMatch(/^[0-9a-f-]{36}$/);

    await inTx(app, a, (client) =>
      client.query(
        `UPDATE app.posting_runs SET status = 'clean', finished_at = now() WHERE id = $1`,
        [firstId],
      ),
    );
    await expect(insertRun(a)).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });

  it('finished_at follows the status and generation is at least 1; row security hides other tenants', async () => {
    const a = await newScope();
    const b = await newScope();

    await expect(insertRun(a, { status: 'clean', finishedAt: null })).rejects.toMatchObject({
      code: '23514',
      constraint: 'posting_runs_finished_check',
    });
    await expect(insertRun(a, { generation: 0 })).rejects.toMatchObject({
      code: '23514',
      constraint: 'posting_runs_generation_check',
    });

    await insertRun(a);
    const { rows } = await inTx(rlsApp, b, (client) =>
      client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM app.posting_runs WHERE tenant_id = $1',
        [a.tenantId],
      ),
    );
    expect(rows[0]?.count).toBe(0);
  });
});
