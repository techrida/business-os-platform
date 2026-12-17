// 0955_user_sign_ins (P7 C08), with src/schema/user-sign-ins.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/user-sign-ins-schema.test.ts
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AUDIT_ALLOWLIST, checkAudit } from './check-audit.js';
import { checkRls, describeRlsViolations } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { userSignIns } from './schema/user-sign-ins.js';
import { createStaffUser, createTenantWithEntity, inFixtureTx } from './testing/fixtures.js';
import {
  drizzleShape,
  emptyTableShape,
  parseSql,
  sortedTableShape,
  type SchemaShapeOptions,
} from './testing/schema-shape.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = readFileSync(
  new URL('../migrations/0955_user_sign_ins.sql', import.meta.url),
  'utf8',
);

const DRIZZLE: Record<string, PgTable> = { user_sign_ins: userSignIns };
const SHAPE_OPTIONS: SchemaShapeOptions = { includeColumnTypes: false, alterMode: 'existing' };

interface Scope {
  tenantId: string;
  organizationId: string;
  userId: string;
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
let tenantA: Scope;
let tenantB: Scope;

async function inTx<T>(scope: Scope, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return inFixtureTx(app, scope, fn);
}

async function insertSignIn(
  scope: Scope,
  userId = scope.userId,
  values: { app?: string; ip?: string | null; userAgent?: string | null; sessionRef?: string } = {},
): Promise<void> {
  await inTx(scope, (client) =>
    client.query(
      `INSERT INTO app.user_sign_ins (tenant_id, user_id, app, ip, user_agent, session_ref)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        scope.tenantId,
        userId,
        values.app ?? 'workspace',
        values.ip ?? null,
        values.userAgent ?? null,
        values.sessionRef ?? 'a'.repeat(64),
      ],
    ),
  );
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });

  const a = await createTenantWithEntity(app);
  const b = await createTenantWithEntity(app);
  const userA = await createStaffUser(app, a);
  const userB = await createStaffUser(app, b);
  tenantA = { tenantId: a.tenantId, organizationId: a.organizationId, userId: userA.userId };
  tenantB = { tenantId: b.tenantId, organizationId: b.organizationId, userId: userB.userId };
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0955 user_sign_ins', () => {
  it('the Drizzle table describes the SQL; tenancy and audit checks pass', async () => {
    const parsed = parseSql(SQL_TEXT, SHAPE_OPTIONS);
    expect([...parsed.keys()]).toEqual(Object.keys(DRIZZLE));
    expect(getTableConfig(userSignIns).schema).toBe('app');
    const sqlShape = parsed.get('user_sign_ins') ?? emptyTableShape();
    expect(sortedTableShape(drizzleShape(userSignIns, SHAPE_OPTIONS))).toEqual(
      sortedTableShape(sqlShape),
    );
    expect(AUDIT_ALLOWLIST).toContain('app.user_sign_ins');
    expect(SQL_TEXT).not.toContain('audit.attach');

    const tenancy = await checkTenancy(owner);
    expect(tenancy, describeViolations(tenancy)).toEqual([]);
    expect(await checkAudit(owner)).toEqual([]);
    const rls = (await checkRls(owner)).filter(
      (violation) => violation.table === 'app.user_sign_ins',
    );
    expect(rls, describeRlsViolations(rls)).toEqual([]);
  });

  it('refuses a bad app, ref or user agent and a user of another tenant', async () => {
    await expect(insertSignIn(tenantA, tenantA.userId, { app: 'mobile' })).rejects.toMatchObject({
      constraint: 'user_sign_ins_app_check',
    });
    await expect(
      insertSignIn(tenantA, tenantA.userId, { sessionRef: 'xyz' }),
    ).rejects.toMatchObject({
      constraint: 'user_sign_ins_session_ref_check',
    });
    await expect(
      insertSignIn(tenantA, tenantA.userId, { userAgent: 'x'.repeat(501) }),
    ).rejects.toMatchObject({ constraint: 'user_sign_ins_user_agent_check' });
    await expect(insertSignIn(tenantA, tenantB.userId)).rejects.toMatchObject({
      constraint: 'user_sign_ins_user_fk',
    });

    await expect(
      insertSignIn(tenantA, tenantA.userId, {
        app: 'workspace',
        ip: '2001:db8::1',
        userAgent: 'x'.repeat(500),
        sessionRef: 'f'.repeat(64),
      }),
    ).resolves.toBeUndefined();
  });

  it('a tenant reads only its own sign-ins', async () => {
    await insertSignIn(tenantA);
    await insertSignIn(tenantB, tenantB.userId, { sessionRef: 'b'.repeat(64) });

    const rows = await inTx(tenantA, async (client) =>
      client.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM app.user_sign_ins ORDER BY tenant_id',
      ),
    );
    expect(rows.rows.map((row) => row.tenant_id)).toEqual([tenantA.tenantId, tenantA.tenantId]);
  });
});
