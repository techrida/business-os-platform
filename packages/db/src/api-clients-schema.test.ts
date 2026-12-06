// 0310_api_clients (P7 unit X-S08), with src/schema/api-clients.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/api-clients-schema.test.ts
//
// What must hold:
//   * D1 the Drizzle table describes the SQL (columns and constraints by name);
//   * D2 checkTenancy() and checkAudit() find nothing, app.api_clients carries the tenant policy, and a write of only
//     last_used_at reaches no audit event;
//   * D3 the audit trail accepts actor kind 'machine' and still refuses an unknown kind.
// Setup mirrors company-accounts-schema.test.ts: migrate as bos_owner, write as bos_app with the entity set per tx.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { API_CLIENT_STATUSES, apiClients } from './schema/api-clients.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0310_api_clients.sql', import.meta.url),
  'utf8',
);

interface Shape {
  columns: string[];
  constraints: string[];
}

function parseSql(text: string): Shape {
  const block = /CREATE TABLE "app"\."api_clients" \(\n([\s\S]*?)\n\);/.exec(text);
  const shape: Shape = { columns: [], constraints: [] };
  for (const line of (block?.[1] ?? '').split('\n')) {
    const constraint = /^\s*CONSTRAINT "(\w+)" /.exec(line);
    if (constraint) shape.constraints.push(constraint[1] ?? '');
    else {
      const column = /^\s*"(\w+)" /.exec(line);
      if (column) shape.columns.push(column[1] ?? '');
    }
  }
  return shape;
}

function drizzleShape(): Shape {
  const config = getTableConfig(apiClients);
  // The tenant_id FK to app.tenants is named by Drizzle's default rule, the same name the SQL gives it.
  return {
    columns: config.columns.map((c) => c.name),
    constraints: [
      ...config.foreignKeys.map((fk) => fk.getName()),
      ...config.uniqueConstraints.map((u) => u.getName() ?? '(unnamed)'),
      ...config.checks.map((c) => c.name),
    ],
  };
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
});

describe('0310 and src/schema/api-clients.ts', () => {
  it('D1 the Drizzle table describes the SQL', () => {
    expect(getTableConfig(apiClients).schema).toBe('app');
    expect(sorted(drizzleShape())).toEqual(sorted(parseSql(SQL_TEXT)));
    const m = /"api_clients_status_check" CHECK \("status" in \(([^)]*)\)\)/.exec(SQL_TEXT);
    const values = (m?.[1] ?? '').split(',').map((v) => v.trim().replaceAll("'", ''));
    expect(values).toEqual([...API_CLIENT_STATUSES]);
    expect(SQL_TEXT).toContain(
      "SELECT audit.attach('app.api_clients', '{}', ARRAY['last_used_at']);",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Against a migrated database
// ---------------------------------------------------------------------------------------------

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(
  pool: Pool,
  scope: Scope,
  fn: (c: PoolClient) => Promise<T>,
  actorKind = 'system',
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', actorKind],
      ['bos.actor_id', 'api-clients-test'],
      ['bos.correlation_id', `api-clients-test:${randomUUID()}`],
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

/** A tenant, its staff user and one API client of that user; returns the client id. */
async function newClient(actorKind = 'system'): Promise<{ scope: Scope; id: string }> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const scope = { tenantId, organizationId };
  const { userId } = await createStaffUser(app, { tenantId, organizationId, idpOrgId });
  const id = randomUUID();
  await inTx(
    app,
    scope,
    (c) =>
      c.query(
        `INSERT INTO app.api_clients (id, tenant_id, organization_id, user_id, name, permission_keys, created_by)
         VALUES ($1, $2, $3, $4, 'Probe', ARRAY['crm.lead.write'], $4)`,
        [id, tenantId, organizationId, userId],
      ),
    actorKind,
  );
  return { scope, id };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:api-clients-test'],
    ['bos.correlation_id', 'api-clients-test-0001'],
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

describe('api_clients on a migrated database', () => {
  it('D2 checkTenancy, checkAudit and the tenant policy', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    expect(await checkAudit(owner)).toEqual([]);
    const rls = (await checkRls(owner)).filter((v) => v.table === 'app.api_clients');
    expect(rls, describeRlsViolations(rls)).toEqual([]);
    const { rows: policies } = await owner.query<{ policyname: string }>(
      `SELECT policyname FROM pg_policies WHERE schemaname = 'app' AND tablename = 'api_clients'`,
    );
    expect(policies.map((p) => p.policyname)).toEqual(['tenant_isolation']);

    const { scope, id } = await newClient();
    const events = async () =>
      (
        await owner.query<{ action: string }>(
          `SELECT action FROM audit.audit_events
            WHERE tenant_id = $1 AND entity_type = 'api_clients' AND entity_id = $2 ORDER BY id`,
          [scope.tenantId, id],
        )
      ).rows.map((r) => r.action);
    expect(await events()).toEqual(['api_clients.insert']);
    await inTx(app, scope, (c) =>
      c.query('UPDATE app.api_clients SET last_used_at = now() WHERE id = $1', [id]),
    );
    expect(await events()).toEqual(['api_clients.insert']);
    await inTx(app, scope, (c) =>
      c.query(`UPDATE app.api_clients SET name = 'Renamed' WHERE id = $1`, [id]),
    );
    expect(await events()).toEqual(['api_clients.insert', 'api_clients.update']);
  });

  it('D3 audit accepts actor kind machine and still refuses unknown kinds', async () => {
    const { scope, id } = await newClient('machine');
    const { rows } = await owner.query<{ actor_kind: string }>(
      `SELECT actor_kind FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'api_clients' AND entity_id = $2`,
      [scope.tenantId, id],
    );
    expect(rows.map((r) => r.actor_kind)).toEqual(['machine']);

    const refused: unknown = await newClient('robot').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(refused).toMatchObject({ code: '23514', constraint: 'audit_events_actor_kind_check' });
  });
});
