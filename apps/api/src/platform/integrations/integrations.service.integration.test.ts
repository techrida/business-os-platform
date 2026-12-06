// Integration test for IntegrationsService (unit X-S06): a real Postgres from Testcontainers (needs Docker), the
// echo adapter and the service built by hand. Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/integrations/integrations.service.integration.test.ts
//
// What must hold: credentials are stored sealed and never returned; adapter, settings and credentials are checked;
// names are unique per adapter in an entity; a change needs the current version and a disabled connection is frozen;
// a call is queued once per idempotency key with its input sealed; "test connection" runs with no transaction open
// and is audited; lists stay in the caller's entity; only a dead call can be retried, and that is audited.
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AuditService } from '../audit/audit.service';
import { type CoreConfig, FieldKeyring } from '../config/config';
import type { Db, DbTransaction } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, type TxScope, withTx } from '../db/tx';
import type { IntegrationAdapter } from './adapter';
import { AdapterRegistry } from './adapter-registry';
import { echoAdapter } from './adapters/echo.adapter';
import { IntegrationSecrets } from './integration-secrets';
import { IntegrationsService } from './integrations.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'echo-secret-value-1234567890';

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let systemPool: Pool;
let db: Db;
let registry: AdapterRegistry;
let secrets: IntegrationSecrets;
let service: IntegrationsService;

interface Who {
  scope: TxScope;
  userId: string;
}

/** Pool clients checked out by the probe adapter's test (T3). */
let busyDuringTest: number | undefined;
/** Runs inside the probe adapter's test, after the pool count is taken (T4). */
let duringTest: (() => Promise<void>) | undefined;
const probeAdapter: IntegrationAdapter = {
  key: 'probe',
  configSchema: z.strictObject({}),
  credentialSchema: null,
  operations: {},
  test: async () => {
    busyDuringTest = appPool.totalCount - appPool.idleCount;
    await duringTest?.();
  },
};

const actor = systemActor('integrations-test');
const inTx = <T>(who: Who, fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(db, who.scope, actor, fn);

async function newTenant(): Promise<Who> {
  const t = await createTenantWithEntity(appPool);
  const scope = { tenantId: t.tenantId, organizationId: t.organizationId };
  const { userId } = await createStaffUser(appPool, { ...t, roleKeys: ['founder'] });
  return { scope, userId };
}

async function secondEntity(who: Who): Promise<Who> {
  const id = randomUUID();
  await inTx(who, (tx) =>
    tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${who.scope.tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
    ),
  );
  return { scope: { tenantId: who.scope.tenantId, organizationId: id }, userId: who.userId };
}

function create(
  who: Who,
  body: {
    adapterKey?: string;
    name?: string;
    config?: Record<string, unknown>;
    credentials?: Record<string, unknown> | undefined;
  } = {},
) {
  return inTx(who, (tx) =>
    service.createConnection(
      tx,
      {
        adapterKey: body.adapterKey ?? 'echo',
        name: body.name ?? `Echo ${randomUUID()}`,
        config: body.config ?? {},
        ...('credentials' in body
          ? { credentials: body.credentials }
          : { credentials: { secret: SECRET } }),
      },
      who.userId,
    ),
  );
}

/** A connection that passed its test. */
async function activeConnection(who: Who): Promise<string> {
  const c = await create(who);
  await service.testConnection(who.scope, actor, c.id);
  return c.id;
}

function queue(
  who: Who,
  connectionId: string,
  input: unknown = { a: 1 },
  key: string = randomUUID(),
) {
  return inTx(who, (tx) => service.call(tx, connectionId, 'echo', input, { idempotencyKey: key }));
}

async function thrown(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    return error as HttpException;
  }
  throw new Error('expected a rejection');
}

const body = (e: HttpException) =>
  e.getResponse() as Record<string, unknown> & {
    details?: Record<string, unknown>;
  };

async function ownerRow(table: string, id: string): Promise<Record<string, unknown>> {
  const { rows } = await ownerPool.query(`SELECT * FROM app.${table} WHERE id = $1`, [id]);
  return rows[0] as Record<string, unknown>;
}

async function auditEvents(tenantId: string, entityId: string) {
  const { rows } = await ownerPool.query<{
    action: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }>(
    `SELECT action, before, after FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2
      ORDER BY occurred_at, id`,
    [tenantId, entityId],
  );
  return rows;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
  db = drizzle({ client: appPool });
  const tenants = new TenantRunner(db, drizzle({ client: systemPool }));
  const keyring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
  secrets = new IntegrationSecrets({ FIELD_ENC_KEYS: keyring } as unknown as CoreConfig);
  registry = new AdapterRegistry();
  registry.register(echoAdapter);
  registry.register(probeAdapter);
  service = new IntegrationsService(db, tenants, registry, secrets, new AuditService(db));
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await systemPool?.end();
  await testDb?.drop();
});

describe('connections', () => {
  it('S1 a connection stores credentials sealed and returns no secret', async () => {
    const a = await newTenant();
    const dto = await create(a);
    expect(dto).toMatchObject({ hasCredentials: true, status: 'draft', adapterKey: 'echo' });
    expect(JSON.stringify(dto)).not.toContain(SECRET);
    const row = await ownerRow('integration_connections', dto.id);
    const sealed = row.credentials_ciphertext as Buffer;
    expect(Buffer.isBuffer(sealed)).toBe(true);
    expect(sealed.includes(Buffer.from(SECRET))).toBe(false);
    expect(secrets.openCredentials(dto.id, sealed)).toEqual({ secret: SECRET });
    const events = await auditEvents(a.scope.tenantId, dto.id);
    expect(events.map((e) => e.action)).toEqual(['integration_connections.insert']);
    expect(events[0]?.after).not.toHaveProperty('credentials_ciphertext');
  });

  it('S2 unknown adapter, bad config and bad credentials are 422 with their rule', async () => {
    const a = await newTenant();
    const rule = async (p: Promise<unknown>) => {
      const e = await thrown(p);
      expect(e.getStatus()).toBe(422);
      return body(e).details?.rule;
    };
    expect(await rule(create(a, { adapterKey: 'nope' }))).toBe('unknown_adapter');
    expect(await rule(create(a, { config: { failTest: 'yes' } }))).toBe('invalid_config');
    expect(await rule(create(a, { credentials: { secret: 'short' } }))).toBe('invalid_credentials');
    expect(await rule(create(a, { adapterKey: 'probe', credentials: { secret: SECRET } }))).toBe(
      'no_credentials',
    );
    const e = await thrown(create(a, { credentials: { secret: 'short' } }));
    expect(JSON.stringify(e.getResponse())).not.toContain('short');
  });

  it('S3 the same name for the same adapter in one entity is 409', async () => {
    const a = await newTenant();
    await create(a, { name: 'Bank' });
    const e = await thrown(create(a, { name: 'Bank' }));
    expect(e.getStatus()).toBe(409);
    expect(body(e).message).toBe('A connection with this name already exists for this adapter.');
  });

  it('S4 an update with an old version is 409 and a disabled connection is frozen', async () => {
    const a = await newTenant();
    const c = await create(a);
    await inTx(a, (tx) => service.updateConnection(tx, c.id, { version: 1, name: 'Renamed' }));
    const stale = await thrown(
      inTx(a, (tx) => service.updateConnection(tx, c.id, { version: 1, name: 'Again' })),
    );
    expect(stale.getStatus()).toBe(409);
    const disabled = await inTx(a, (tx) =>
      service.updateConnection(tx, c.id, { version: 2, status: 'disabled' }),
    );
    expect(disabled.status).toBe('disabled');
    const frozen = await thrown(
      inTx(a, (tx) => service.updateConnection(tx, c.id, { version: 3, name: 'Back' })),
    );
    expect(frozen.getStatus()).toBe(409);
    expect(body(frozen).message).toBe('This connection is disabled.');
  });

  it('S5 new credentials replace the old ones', async () => {
    const a = await newTenant();
    const c = await create(a);
    await inTx(a, (tx) =>
      service.updateConnection(tx, c.id, { version: 1, credentials: { secret: SECRET + 'x' } }),
    );
    const row = await ownerRow('integration_connections', c.id);
    expect(secrets.openCredentials(c.id, row.credentials_ciphertext as Buffer)).toEqual({
      secret: SECRET + 'x',
    });
  });

  it("S6 another entity's connection is not found", async () => {
    const a = await newTenant();
    const c = await create(a);
    const a2 = await secondEntity(a);
    const e = await thrown(
      inTx(a2, (tx) => service.updateConnection(tx, c.id, { version: 1, name: 'Mine' })),
    );
    expect(e.getStatus()).toBe(404);
    expect(body(e).message).toBe('Connection not found');
  });
});

describe('calls', () => {
  it('Q1 call queues a sealed input once per idempotency key', async () => {
    const a = await newTenant();
    const id = await activeConnection(a);
    const first = await queue(a, id, { a: 1 }, 'k1');
    const second = await queue(a, id, { a: 2 }, 'k1');
    expect(first).toEqual({ callId: expect.any(String) as unknown, created: true });
    expect(second).toEqual({ callId: first.callId, created: false });
    const { rows } = await ownerPool.query(
      'SELECT * FROM app.integration_calls WHERE connection_id = $1',
      [id],
    );
    expect(rows).toHaveLength(1);
    const row = rows[0] as Record<string, unknown>;
    expect((row.input_ciphertext as Buffer).includes(Buffer.from('"a":1'))).toBe(false);
    expect(secrets.openInput(first.callId, row.input_ciphertext as Buffer)).toEqual({ a: 1 });
    expect(row).toMatchObject({
      direction: 'out',
      status: 'queued',
      max_attempts: 5,
      request_summary: { keys: ['a'] },
    });
  });

  it('Q2 a draft or disabled connection takes no call', async () => {
    const a = await newTenant();
    const draft = await create(a);
    const e1 = await thrown(queue(a, draft.id));
    expect(e1.getStatus()).toBe(409);
    expect(body(e1).message).toBe('This connection has not passed a test yet.');
    const id = await activeConnection(a);
    await inTx(a, (tx) => service.updateConnection(tx, id, { version: 1, status: 'disabled' }));
    const e2 = await thrown(queue(a, id));
    expect(body(e2).message).toBe('This connection is disabled.');
  });

  it('Q3 an unknown operation is a programming error', async () => {
    const a = await newTenant();
    const id = await activeConnection(a);
    await expect(
      inTx(a, (tx) => service.call(tx, id, 'nope', {}, { idempotencyKey: 'k' })),
    ).rejects.toThrow('Adapter echo has no operation nope');
    await expect(
      inTx(a, (tx) => service.call(tx, id, 'echo', {}, { idempotencyKey: '  ' })),
    ).rejects.toThrow('idempotencyKey must be 1 to 200 characters');
  });
});

describe('test connection', () => {
  it('T1 a passing test moves draft to active and is audited', async () => {
    const a = await newTenant();
    const c = await create(a);
    await expect(service.testConnection(a.scope, actor, c.id)).resolves.toEqual({
      ok: true,
      error: null,
      status: 'active',
    });
    const row = await ownerRow('integration_connections', c.id);
    expect(row.last_ok_at).toBeInstanceOf(Date);
    expect(row.status).toBe('active');
    const tests = (await auditEvents(a.scope.tenantId, c.id)).filter(
      (e) => e.action === 'integrations.connection.test',
    );
    expect(tests).toHaveLength(1);
    expect(tests[0]?.after).toMatchObject({ ok: true, status: 'active' });
  });

  it('T2 a failing test keeps the status and records the error', async () => {
    const a = await newTenant();
    const c = await create(a, { config: { failTest: true } });
    await expect(service.testConnection(a.scope, actor, c.id)).resolves.toEqual({
      ok: false,
      error: 'echo test was asked to fail',
      status: 'draft',
    });
    const row = await ownerRow('integration_connections', c.id);
    expect(row.last_error).toBe('echo test was asked to fail');
    expect(row.status).toBe('draft');
  });

  it('T3 the adapter test runs with no transaction open', async () => {
    const a = await newTenant();
    const c = await create(a, { adapterKey: 'probe', credentials: undefined });
    busyDuringTest = undefined;
    await expect(service.testConnection(a.scope, actor, c.id)).resolves.toMatchObject({ ok: true });
    expect(busyDuringTest).toBe(0);
  });

  it('T4 a test raced by an edit changes nothing (L3 review)', async () => {
    const a = await newTenant();
    const c = await create(a, { adapterKey: 'probe', credentials: undefined });
    duringTest = () =>
      inTx(a, (tx) => service.updateConnection(tx, c.id, { version: 1, name: 'Renamed' })).then(
        () => undefined,
      );
    try {
      await expect(service.testConnection(a.scope, actor, c.id)).resolves.toEqual({
        ok: false,
        error: 'The settings changed during the test. Test again.',
        status: 'draft',
      });
    } finally {
      duringTest = undefined;
    }
    const row = await ownerRow('integration_connections', c.id);
    expect(row.status).toBe('draft');
    expect(row.last_ok_at).toBeNull();
  });
});

describe('lists', () => {
  it("L1 connections list only the caller's entity, credentials never included", async () => {
    const a = await newTenant();
    const b = await newTenant();
    const mine = await create(a, { name: 'A one' });
    await create(b, { name: 'B one' });
    const items = await service.listConnections(a.scope);
    expect(items.map((c) => c.id)).toEqual([mine.id]);
    expect(JSON.stringify(items)).not.toContain(SECRET);
    expect(service.listAdapters()).toEqual([
      { key: 'echo', operations: ['echo'], hasInbound: true, hasCredentials: true },
      { key: 'probe', operations: [], hasInbound: false, hasCredentials: false },
    ]);
  });

  it('L2 calls page newest first with a total and filters', async () => {
    const a = await newTenant();
    const id = await activeConnection(a);
    const other = await activeConnection(a);
    const ids: string[] = [];
    for (let i = 0; i < 30; i += 1) ids.push((await queue(a, id)).callId);
    await queue(a, other);
    await ownerPool.query(
      `UPDATE app.integration_calls SET status = 'dead', finished_at = now() WHERE id = ANY($1::uuid[])`,
      [ids.slice(0, 3)],
    );
    const page = await service.listCalls(a.scope, id, { limit: 25, offset: 0 });
    expect(page.total).toBe(30);
    expect(page.items).toHaveLength(25);
    expect(page.items.every((c) => c.connectionId === id)).toBe(true);
    expect(page.items[0]?.id).toBe(ids[29]);
    const dead = await service.listCalls(a.scope, id, { limit: 25, offset: 0, status: 'dead' });
    expect(dead.total).toBe(3);
    expect(dead.items.every((c) => c.status === 'dead' && c.nextAttemptAt === null)).toBe(true);
    const b = await newTenant();
    await expect(service.listCalls(b.scope, id, { limit: 25, offset: 0 })).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('retry', () => {
  async function deadCall(who: Who): Promise<{ connectionId: string; callId: string }> {
    const connectionId = await activeConnection(who);
    const { callId } = await queue(who, connectionId);
    await ownerPool.query(
      `UPDATE app.integration_calls SET status = 'dead', attempts = 5, finished_at = now(), error = 'x'
        WHERE id = $1`,
      [callId],
    );
    return { connectionId, callId };
  }

  it('Y1 retry puts a dead call back in the queue and audits it', async () => {
    const a = await newTenant();
    const { callId } = await deadCall(a);
    const dto = await inTx(a, (tx) => service.retryCall(tx, callId));
    expect(dto).toMatchObject({ status: 'queued', attempts: 0, error: null, finishedAt: null });
    const events = await auditEvents(a.scope.tenantId, callId);
    expect(events.map((e) => e.action)).toEqual(['integrations.call.retry']);
    expect(events[0]?.before).toMatchObject({ status: 'dead', attempts: 5 });
    expect(events[0]?.after).toMatchObject({ status: 'queued' });
  });

  it('Y2 retry of a call that is not dead is integration_call_not_dead', async () => {
    const a = await newTenant();
    const id = await activeConnection(a);
    const { callId } = await queue(a, id);
    const e = await thrown(inTx(a, (tx) => service.retryCall(tx, callId)));
    expect(e.getStatus()).toBe(409);
    expect(body(e).code).toBe('integration_call_not_dead');
    const b = await newTenant();
    await expect(inTx(b, (tx) => service.retryCall(tx, callId))).rejects.toMatchObject({
      status: 404,
    });
  });

  it('Y3 retry on a disabled connection is refused', async () => {
    const a = await newTenant();
    const { connectionId, callId } = await deadCall(a);
    await inTx(a, (tx) =>
      service.updateConnection(tx, connectionId, { version: 1, status: 'disabled' }),
    );
    const e = await thrown(inTx(a, (tx) => service.retryCall(tx, callId)));
    expect(e.getStatus()).toBe(409);
    expect(body(e).message).toBe('This connection is disabled.');
  });
});
