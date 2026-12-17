// D1: migration 0575 and gl-runs.ts must describe the same columns, keys, checks and indexes.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { postingRuns } from './schema/gl-runs.js';
import { createStaffUser, createTenantWithEntity, inFixtureTx } from './testing/fixtures.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
  type SchemaShapeOptions,
} from './testing/schema-shape.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL = readFileSync(new URL('../migrations/0575_posting_runs.sql', import.meta.url), 'utf8');
const SHAPE_OPTIONS: SchemaShapeOptions = { includeColumnTypes: false };

describe('0575_posting_runs and src/schema/gl-runs.ts', () => {
  it('0575 and gl-runs.ts declare the same columns, keys, checks and indexes', () => {
    expect(getTableConfig(postingRuns).schema).toBe('app');
    expect(getTableConfig(postingRuns).name).toBe('posting_runs');
    expect(sortedTableShape(drizzleShape(postingRuns, SHAPE_OPTIONS))).toEqual(
      sortedTableShape(parseSql(SQL, SHAPE_OPTIONS).get('posting_runs') ?? emptyTableShape()),
    );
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

const inTx = inFixtureTx;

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
