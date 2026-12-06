// 0306_webhook_subscriptions and 0307_webhook_deliveries (unit X-S04), with src/schema/webhooks.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/webhooks-schema.test.ts
//
// What must hold:
//   * the Drizzle tables describe the SQL (columns, constraints, index names);
//   * subscriptions are audited without their sealed secret; deliveries are plumbing on the allowlist;
//   * checkTenancy(), checkAudit() and assertRls() find nothing on the migrated schema;
//   * another tenant reads and writes nothing (policy tenant_isolation), and a delivery belongs to a webhook and an
//     event of its own entity (composite keys);
//   * the CHECKs refuse an http address, an empty type list and unknown statuses;
//   * a name is unique among live webhooks, and an (event, webhook) pair has one first delivery.
// Setup mirrors events-schema.test.ts: migrate as bos_owner, write as bos_app with the acting entity set per tx.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AUDIT_ALLOWLIST, checkAudit } from './check-audit.js';
import { assertRls } from './check-rls.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_SUBSCRIPTION_STATUSES,
  webhookDeliveries,
  webhookSubscriptions,
} from './schema/webhooks.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const SQL_TEXT = ['0306_webhook_subscriptions', '0307_webhook_deliveries']
  .map((name) => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'))
  .join('\n');

const DRIZZLE: Record<string, PgTable> = {
  webhook_subscriptions: webhookSubscriptions,
  webhook_deliveries: webhookDeliveries,
};

/** The ledger lists (names/platform/tables.md 4c, api.md 3c); the contracts test C1 pins the @bos/contracts copy. */
const LEDGER_SUBSCRIPTION_STATUSES = ['active', 'paused', 'disabled'];
const LEDGER_DELIVERY_STATUSES = ['pending', 'sending', 'delivered', 'dead'];

interface Shape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

/** Index NAMES only: the partial and the DESC index lines do not fit a column-list comparison. */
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
    /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree/g,
  )) {
    tables.get(m[2] ?? '')?.indexes.push(m[1] ?? '');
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
    indexes: config.indexes.map((i) => i.config.name ?? '(unnamed)'),
  };
}

const sorted = (s: Shape): Shape => ({
  columns: [...s.columns].sort(),
  constraints: [...s.constraints].sort(),
  indexes: [...s.indexes].sort(),
});

/** The values inside `"<name>" CHECK ("status" in (...))` of SQL_TEXT. */
function checkValues(name: string): string[] {
  const m = new RegExp(String.raw`"${name}" CHECK \("status" in \(([^)]*)\)\)`).exec(SQL_TEXT);
  if (m === null) throw new Error(`no CHECK ${name}`);
  return (m[1] ?? '').split(',').map((v) => v.trim().replaceAll("'", ''));
}

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
/** bos_app itself, for the test that proves row-level security (the bypass role would skip it). */
let rlsApp: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

/** Runs fn in one transaction on `pool`, with the actor and acting entity set (like withTx). */
async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:webhooks-schema-test'],
      ['bos.correlation_id', `webhooks-schema-test:${randomUUID()}`],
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

interface TestScope extends Scope {
  userId: string;
}

async function newScope(): Promise<TestScope> {
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, { tenantId, organizationId, idpOrgId });
  return { tenantId, organizationId, userId };
}

/** A second legal entity of `tenantId`. */
async function insertEntity(tenantId: string): Promise<string> {
  const id = randomUUID();
  await app.query(
    `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
     VALUES ($1, $2, $1, $3, $3, $3, false)`,
    [id, tenantId, `E-${id}`],
  );
  return id;
}

interface SubOverrides {
  tenant_id?: string;
  organization_id?: string;
  name?: string;
  url?: string;
  event_types?: string;
  status?: string;
}

/** Inserts one webhook for `scope` (or the overridden keys) and returns its id. */
async function insertSub(c: PoolClient, scope: TestScope, overrides: SubOverrides = {}) {
  const row = {
    tenant_id: scope.tenantId,
    organization_id: scope.organizationId,
    name: `hook-${randomUUID()}`,
    url: 'https://receiver.example/hooks',
    event_types: '{approval.decided}',
    status: 'active',
    ...overrides,
  };
  const result = await c.query<{ id: string }>(
    `INSERT INTO app.webhook_subscriptions
       (tenant_id, organization_id, name, url, secret_ciphertext, event_types, status, created_by)
     VALUES ($1, $2, $3, $4, '\\x00'::bytea, $5::text[], $6, $7)
     RETURNING id`,
    [
      row.tenant_id,
      row.organization_id,
      row.name,
      row.url,
      row.event_types,
      row.status,
      scope.userId,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('insert returned no row');
  return id;
}

/** Inserts one approval.decided event for `scope` and returns its id (as events-schema.test.ts). */
async function insertEvent(c: PoolClient, scope: Scope) {
  const result = await c.query<{ id: string }>(
    `INSERT INTO app.domain_events
       (tenant_id, organization_id, type, type_version, entity_type, entity_id, payload,
        actor_kind, actor_id, correlation_id)
     VALUES ($1, $2, 'approval.decided', 1, 'approval_request', $3, '{}', 'system',
        'system:webhooks-schema-test', 'webhooks-schema-test')
     RETURNING id`,
    [scope.tenantId, scope.organizationId, randomUUID()],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('insert returned no row');
  return id;
}

interface DeliveryRow {
  tenantId: string;
  organizationId: string;
  subscriptionId: string;
  eventId: string;
  replaySeq?: number;
  status?: string;
}

async function insertDelivery(c: PoolClient, d: DeliveryRow) {
  const result = await c.query<{ id: string }>(
    `INSERT INTO app.webhook_deliveries
       (tenant_id, organization_id, subscription_id, event_id, replay_seq, status)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      d.tenantId,
      d.organizationId,
      d.subscriptionId,
      d.eventId,
      d.replaySeq ?? 0,
      d.status ?? 'pending',
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('insert returned no row');
  return id;
}

let A: TestScope;
let A2: TestScope;
let B: TestScope;

beforeAll(async () => {
  testDb = await createTestDatabase();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  // The audit trigger refuses a write with no actor; plain app.query() calls get one from the role.
  for (const [key, value] of [
    ['bos.actor_kind', 'system'],
    ['bos.actor_id', 'system:webhooks-schema-test'],
    ['bos.correlation_id', 'webhooks-schema-test-0001'],
  ]) {
    await bosAdmin.query(`ALTER ROLE bos_app IN DATABASE ${testDb.name} SET ${key} = '${value}'`);
    // Role settings are not inherited: the bypass test role (X-T06) needs the same test actor.
    await bosAdmin.query(
      `ALTER ROLE bos_app_bypass IN DATABASE ${testDb.name} SET ${key} = '${value}'`,
    );
  }
  await bosAdmin.end();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appBypassUrl, max: 2 });
  rlsApp = new Pool({ connectionString: testDb.appUrl, max: 1 });
  A = await newScope();
  B = await newScope();
  const a2 = await insertEntity(A.tenantId);
  A2 = { tenantId: A.tenantId, organizationId: a2, userId: A.userId };
});

afterAll(async () => {
  await app?.end();
  await rlsApp?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0306_webhook_subscriptions and 0307_webhook_deliveries', () => {
  it('S1 0306, 0307 and src/schema/webhooks.ts describe the same tables', () => {
    const parsed = parseSql(SQL_TEXT);
    expect([...parsed.keys()].sort()).toEqual(Object.keys(DRIZZLE).sort());
    for (const [name, table] of Object.entries(DRIZZLE)) {
      expect(getTableConfig(table).schema, name).toBe('app');
      // The primary key is inline in the SQL column line and not a named constraint on either side.
      const sqlShape = parsed.get(name) ?? { columns: [], constraints: [], indexes: [] };
      expect(sorted(drizzleShape(table)), name).toEqual(sorted(sqlShape));
    }
  });

  it('S2 audits subscriptions without their secret or address and lists deliveries as plumbing', async () => {
    // R-75 Q1: a receiver URL often carries a token, so it is redacted like the sealed secret.
    expect(SQL_TEXT).toContain(
      "audit.attach('app.webhook_subscriptions', ARRAY['secret_ciphertext', 'url'])",
    );
    expect(SQL_TEXT).not.toContain("audit.attach('app.webhook_deliveries'");
    expect(AUDIT_ALLOWLIST).toContain('app.webhook_deliveries');
    await expect(checkAudit(owner)).resolves.toEqual([]);

    const id = await inTx(app, A, (c) => insertSub(c, A));
    await inTx(app, A, (c) =>
      c.query('UPDATE app.webhook_subscriptions SET consecutive_failures = 1 WHERE id = $1', [id]),
    );
    const { rows } = await owner.query<{ action: string; before: object | null; after: object }>(
      'SELECT action, before, after FROM audit.audit_events WHERE entity_id = $1 ORDER BY seq',
      [id],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'webhook_subscriptions.insert',
      'webhook_subscriptions.update',
    ]);
    for (const row of rows) {
      for (const image of [row.before, row.after]) {
        if (image === null) continue;
        expect(image).not.toHaveProperty('url');
        expect(image).not.toHaveProperty('secret_ciphertext');
      }
    }
  });

  it('S3 passes the tenancy check and the tenant policy check', async () => {
    const violations = await checkTenancy(owner);
    expect(violations, describeViolations(violations)).toEqual([]);
    await expect(assertRls(owner)).resolves.toBeUndefined();
  });

  it('S4 keeps the status lists equal to the exported constants', () => {
    expect(checkValues('webhook_subscriptions_status_check')).toEqual(LEDGER_SUBSCRIPTION_STATUSES);
    expect([...WEBHOOK_SUBSCRIPTION_STATUSES]).toEqual(LEDGER_SUBSCRIPTION_STATUSES);
    expect(checkValues('webhook_deliveries_status_check')).toEqual(LEDGER_DELIVERY_STATUSES);
    expect([...WEBHOOK_DELIVERY_STATUSES]).toEqual(LEDGER_DELIVERY_STATUSES);
  });

  it('S5 tenant B reads no webhook or delivery of tenant A and cannot write one for A', async () => {
    const a = await newScope();
    const b = await newScope();
    await inTx(rlsApp, a, async (c) => {
      const subscriptionId = await insertSub(c, a);
      const eventId = await insertEvent(c, a);
      await insertDelivery(c, { ...a, subscriptionId, eventId });
    });
    const counts = (c: PoolClient) =>
      c.query<{ subs: number; deliveries: number }>(
        `SELECT (SELECT count(*) FROM app.webhook_subscriptions)::int AS subs,
                (SELECT count(*) FROM app.webhook_deliveries)::int AS deliveries`,
      );
    const seenByB = await inTx(rlsApp, b, counts);
    expect(seenByB.rows[0]).toEqual({ subs: 0, deliveries: 0 });
    await expect(
      inTx(rlsApp, b, (c) => insertSub(c, { ...a, userId: a.userId })),
    ).rejects.toMatchObject({ code: '42501' });
    const seenByA = await inTx(rlsApp, a, counts);
    expect(seenByA.rows[0]).toEqual({ subs: 1, deliveries: 1 });
  });

  it('S6 a delivery belongs to a webhook and an event of its own entity', async () => {
    const { subscriptionId, eventId } = await inTx(app, A, async (c) => ({
      subscriptionId: await insertSub(c, A),
      eventId: await insertEvent(c, A),
    }));
    await expect(
      inTx(app, A, (c) =>
        insertDelivery(c, { ...A, organizationId: A2.organizationId, subscriptionId, eventId }),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'webhook_deliveries_subscription_fk' });
    const eventOfB = await inTx(app, B, (c) => insertEvent(c, B));
    await expect(
      inTx(app, A, (c) => insertDelivery(c, { ...A, subscriptionId, eventId: eventOfB })),
    ).rejects.toMatchObject({ code: '23503', constraint: 'webhook_deliveries_event_fk' });
  });

  it('S7 refuses an http address, an empty type list and unknown statuses', async () => {
    await expect(
      inTx(app, A, (c) => insertSub(c, A, { url: 'http://x.example' })),
    ).rejects.toMatchObject({ code: '23514', constraint: 'webhook_subscriptions_url_check' });
    await expect(inTx(app, A, (c) => insertSub(c, A, { event_types: '{}' }))).rejects.toMatchObject(
      { code: '23514', constraint: 'webhook_subscriptions_event_types_check' },
    );
    await expect(inTx(app, A, (c) => insertSub(c, A, { status: 'gone' }))).rejects.toMatchObject({
      code: '23514',
      constraint: 'webhook_subscriptions_status_check',
    });
    const { subscriptionId, eventId } = await inTx(app, A, async (c) => ({
      subscriptionId: await insertSub(c, A),
      eventId: await insertEvent(c, A),
    }));
    await expect(
      inTx(app, A, (c) => insertDelivery(c, { ...A, subscriptionId, eventId, status: 'lost' })),
    ).rejects.toMatchObject({ code: '23514', constraint: 'webhook_deliveries_status_check' });
  });

  it('S8 a name is unique among live webhooks only', async () => {
    const name = `same-${randomUUID()}`;
    const first = await inTx(app, A, (c) => insertSub(c, A, { name }));
    await expect(inTx(app, A, (c) => insertSub(c, A, { name }))).rejects.toMatchObject({
      code: '23505',
      constraint: 'webhook_subscriptions_tenant_org_name_unique',
    });
    await inTx(app, A, (c) =>
      c.query('UPDATE app.webhook_subscriptions SET deleted_at = now() WHERE id = $1', [first]),
    );
    await expect(inTx(app, A, (c) => insertSub(c, A, { name }))).resolves.toEqual(
      expect.any(String),
    );
    await expect(inTx(app, A2, (c) => insertSub(c, A2, { name }))).resolves.toEqual(
      expect.any(String),
    );
  });

  it('S9 one first delivery per webhook and event', async () => {
    const d = await inTx(app, A, async (c) => {
      const subscriptionId = await insertSub(c, A);
      const eventId = await insertEvent(c, A);
      await insertDelivery(c, { ...A, subscriptionId, eventId });
      return { ...A, subscriptionId, eventId };
    });
    await expect(inTx(app, A, (c) => insertDelivery(c, d))).rejects.toMatchObject({
      code: '23505',
      constraint: 'webhook_deliveries_tenant_subscription_event_replay_unique',
    });
    await expect(inTx(app, A, (c) => insertDelivery(c, { ...d, replaySeq: 1 }))).resolves.toEqual(
      expect.any(String),
    );
  });
});
