// Integration test for check-rls: databases of its own on the run's shared postgres:16-alpine (needs Docker).
// Run with: pnpm --filter @bos/db exec vitest run src/check-rls.test.ts
//
// The checker's logic runs on an unmigrated database with its own schemas and a stand-in app.current_tenant_id()
// of the same text as migration 0300; each case runs inside BEGIN / ROLLBACK. The last two cases run on a fully
// migrated database as the owner: the real helper's policy passes, and so does the migrated schema.
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assertRls, checkRls, RLS_PENDING, type RlsOptions } from './check-rls.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let bareDb: TestDatabase;
let bare: Pool;
let migratedDb: TestDatabase;
let owner: Pool;

beforeAll(async () => {
  // No migration: the file builds its own schemas.
  bareDb = await createTestDatabase({ migrated: false });
  bare = new Pool({ connectionString: bareDb.adminUrl, max: 2 });
  await bare.query('CREATE SCHEMA app');
  await bare.query('CREATE SCHEMA audit');
  await bare.query('CREATE SCHEMA ops');
  await bare.query(
    `CREATE FUNCTION "app"."current_tenant_id"() RETURNS uuid
     LANGUAGE sql STABLE
     SET search_path = pg_catalog
     AS $$ SELECT nullif(current_setting('bos.tenant_id', true), '')::uuid $$`,
  );
  migratedDb = await createTestDatabase();
  owner = new Pool({ connectionString: migratedDb.ownerUrl, max: 2 });
});

afterAll(async () => {
  await bare?.end();
  await bareDb?.drop();
  await owner?.end();
  await migratedDb?.drop();
});

/** Runs the setup SQL in a transaction, calls `fn`, and rolls back so cases never leak into each other. */
async function inRollback<T>(
  pool: Pool,
  setupSql: readonly string[],
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const sql of setupSql) await client.query(sql);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

const violationsFor = (setupSql: readonly string[], options: RlsOptions = { pending: [] }) =>
  inRollback(bare, setupSql, (client) => checkRls(client, options));

const TABLE = 'CREATE TABLE app.t (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)';
const ENABLE = 'ALTER TABLE app.t ENABLE ROW LEVEL SECURITY';
const STANDARD = `USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id())`;
const policy = (body = STANDARD, name = 'tenant_isolation', table = 'app.t') =>
  `CREATE POLICY ${name} ON ${table} ${body}`;

describe('check-rls', () => {
  it('passes on empty schemas', async () => {
    await expect(checkRls(bare, { pending: [] })).resolves.toEqual([]);
    await expect(assertRls(bare, { pending: [] })).resolves.toBeUndefined();
  });

  it('flags a tenant table with row-level security off', async () => {
    expect(await violationsFor([TABLE])).toEqual([
      { table: 'app.t', rule: 'missing_policy', detail: 'row-level security is not enabled' },
    ]);
  });

  it('flags row-level security on with no policy', async () => {
    expect(await violationsFor([TABLE, ENABLE])).toEqual([
      { table: 'app.t', rule: 'missing_policy', detail: 'no policy' },
    ]);
  });

  it('accepts the standard policy', async () => {
    expect(await violationsFor([TABLE, ENABLE, policy()])).toEqual([]);
  });

  it.each([
    { case: 'another policy name', setup: [policy(STANDARD, 'other_name')], detail: /^name/ },
    {
      case: 'two policies',
      setup: [policy(), policy(STANDARD, 'second')],
      detail: /^expected one policy, found: second, tenant_isolation$/,
    },
    {
      case: 'FOR SELECT',
      setup: [policy('FOR SELECT USING (tenant_id = app.current_tenant_id())')],
      detail: /^command/,
    },
    { case: 'TO bos_app', setup: [policy(`TO bos_app ${STANDARD}`)], detail: /^roles/ },
    {
      case: 'USING (true)',
      setup: [policy('USING (true) WITH CHECK (tenant_id = app.current_tenant_id())')],
      detail: /^using/,
    },
    {
      case: 'a quoted "Tenant_ID" column next to tenant_id',
      setup: [
        'ALTER TABLE app.t ADD COLUMN "Tenant_ID" uuid',
        policy(
          'USING ("Tenant_ID" = app.current_tenant_id()) WITH CHECK ("Tenant_ID" = app.current_tenant_id())',
        ),
      ],
      detail: /^using/,
    },
    {
      case: 'a quoted "tenant _id" column, printed with quote_all_identifiers on',
      setup: [
        'SET LOCAL quote_all_identifiers = on',
        'ALTER TABLE app.t ADD COLUMN "tenant _id" uuid',
        policy(
          'USING ("tenant _id" = app.current_tenant_id()) WITH CHECK ("tenant _id" = app.current_tenant_id())',
        ),
      ],
      detail: /^using/,
    },
    {
      case: 'the standard USING with no WITH CHECK',
      setup: [policy('USING (tenant_id = app.current_tenant_id())')],
      detail: /^check/,
    },
  ])('flags a policy that is not the standard one: $case', async ({ setup, detail }) => {
    const violations = await violationsFor([TABLE, ENABLE, ...setup]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ table: 'app.t', rule: 'wrong_policy' });
    expect(violations[0]!.detail).toMatch(detail);
  });

  it('a pending table passes bare and fails once it has a policy', async () => {
    const pending = { pending: ['app.t'] };
    expect(await violationsFor([TABLE], pending)).toEqual([]);
    expect(await violationsFor([TABLE, ENABLE], pending)).toEqual([
      { table: 'app.t', rule: 'pending_has_policy', detail: 'remove it from RLS_PENDING' },
    ]);
  });

  it('flags FORCE ROW LEVEL SECURITY', async () => {
    expect(
      await violationsFor([TABLE, ENABLE, policy(), 'ALTER TABLE app.t FORCE ROW LEVEL SECURITY']),
    ).toEqual([{ table: 'app.t', rule: 'forced', detail: 'FORCE ROW LEVEL SECURITY is set' }]);
  });

  it('ignores a table with no tenant_id but checks app.tenants on id', async () => {
    const tenants = 'CREATE TABLE app.tenants (id uuid PRIMARY KEY)';
    expect(await violationsFor(['CREATE TABLE app.plain (id uuid PRIMARY KEY)'])).toEqual([]);
    expect(await violationsFor([tenants])).toEqual([
      { table: 'app.tenants', rule: 'missing_policy', detail: 'row-level security is not enabled' },
    ]);
    expect(
      await violationsFor([
        tenants,
        'ALTER TABLE app.tenants ENABLE ROW LEVEL SECURITY',
        policy(
          'USING (id = app.current_tenant_id()) WITH CHECK (id = app.current_tenant_id())',
          'tenant_isolation',
          'app.tenants',
        ),
      ]),
    ).toEqual([]);
  });

  it('checks only the schemas asked for', async () => {
    const opsTable = 'CREATE TABLE ops.t (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)';
    expect(await violationsFor([opsTable])).toEqual([]);
    expect(await violationsFor([opsTable], { pending: [], schemas: ['ops'] })).toEqual([
      { table: 'ops.t', rule: 'missing_policy', detail: 'row-level security is not enabled' },
    ]);
  });

  it('assertRls names the table and the rule', async () => {
    const message = await inRollback(
      bare,
      ['CREATE TABLE app.bad (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)'],
      async (client) => {
        try {
          await assertRls(client, { pending: [] });
          return '';
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
    );
    expect(message).toContain('app.bad: missing_policy');
  });

  it('the real helper builds a policy the check accepts', async () => {
    const violations = await inRollback(
      owner,
      [
        'CREATE TABLE app.rls_check_sample (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)',
        "SELECT app.enable_tenant_rls('app.rls_check_sample')",
      ],
      (client) => checkRls(client),
    );
    expect(violations).toEqual([]);
  });

  it('the real helper policy passes when every identifier is printed quoted', async () => {
    const violations = await inRollback(
      owner,
      [
        'SET LOCAL quote_all_identifiers = on',
        'CREATE TABLE app.rls_check_quoted (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)',
        "SELECT app.enable_tenant_rls('app.rls_check_quoted')",
      ],
      (client) => checkRls(client),
    );
    expect(violations).toEqual([]);
  });

  it('the migrated schema passes and every pending name is a real table', async () => {
    await expect(assertRls(owner)).resolves.toBeUndefined();
    const { rows } = await owner.query<{ name: string }>(
      'SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass(name) IS NULL',
      [[...RLS_PENDING]],
    );
    expect(rows).toEqual([]);
  });
});
