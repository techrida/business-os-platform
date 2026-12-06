// Integration test for IntegrationCallRunner (unit X-S06): a real Postgres from Testcontainers (needs Docker), the
// echo adapter, fake notify and alerts, and a clock the test moves. Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/integrations/call-runner.integration.test.ts
//
// What must hold: a call succeeds and resets the failure count; a retryable failure waits by the back-off and goes
// dead at its last attempt; a permanent failure goes dead at once; a stale claim is reclaimed; ten dead calls in a row
// move the connection to error and tell the Founder; the runner stays in its tenant; credentials never reach a column,
// an audit event or a log line; a long error is cut to 2 KiB.
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity, integrationConnections } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { type CoreConfig, FieldKeyring } from '../config/config';
import type { Db, DbTransaction } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, type TxScope, withTx } from '../db/tx';
import type { NotifyService } from '../notify/notify.service';
import { AdapterPermanentError, AdapterRetryableError, type IntegrationAdapter } from './adapter';
import { AdapterRegistry } from './adapter-registry';
import { echoAdapter } from './adapters/echo.adapter';
import { IntegrationCallRunner } from './call-runner';
import { IntegrationSecrets } from './integration-secrets';
import { IntegrationsService } from './integrations.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'echo-secret-value-1234567890';
const MINUTE = 60_000;

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let systemPool: Pool;
let db: Db;
let service: IntegrationsService;
let runner: IntegrationCallRunner;
let registry: AdapterRegistry;
let secrets: IntegrationSecrets;
let now: Date;
const notify = { notifyRole: vi.fn() };

/** The call ids the recorder adapter was run with; it fails retryably so the call comes back. */
const seenCallIds: string[] = [];
/** Runs inside `record` after the id is noted (R9). */
let onRecord: (() => Promise<void>) | undefined;
const recorderAdapter: IntegrationAdapter = {
  key: 'recorder',
  configSchema: z.strictObject({}),
  credentialSchema: null,
  operations: {
    record: {
      input: z.strictObject({}),
      output: z.strictObject({}),
      run: async (ctx) => {
        seenCallIds.push(ctx.callId);
        await onRecord?.();
        throw new AdapterRetryableError('try again');
      },
    },
    /** A provider error that quotes the input back (K1). */
    leak: {
      input: z.strictObject({ token: z.string() }),
      output: z.strictObject({}),
      run: (_ctx, input) =>
        Promise.reject(
          new AdapterPermanentError(
            `provider said: bad token ${(input as { token: string }).token}`,
          ),
        ),
    },
    /** A provider error longer than the column keeps (K3). */
    long: {
      input: z.strictObject({}),
      output: z.strictObject({}),
      run: () => Promise.reject(new AdapterPermanentError('x'.repeat(5000))),
    },
  },
  test: () => Promise.resolve(),
};
const alerts = { raise: vi.fn().mockResolvedValue({ sent: true }) };

interface Who {
  scope: TxScope;
  userId: string;
}

const actor = systemActor('integrations-runner-test');
const inTx = <T>(who: Who, fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(db, who.scope, actor, fn);

async function newTenant(): Promise<Who> {
  const t = await createTenantWithEntity(appPool);
  const scope = { tenantId: t.tenantId, organizationId: t.organizationId };
  const { userId } = await createStaffUser(appPool, { ...t, roleKeys: ['founder'] });
  return { scope, userId };
}

async function activeConnection(who: Who, name = `Echo ${randomUUID()}`): Promise<string> {
  const c = await inTx(who, (tx) =>
    service.createConnection(
      tx,
      { adapterKey: 'echo', name, config: {}, credentials: { secret: SECRET } },
      who.userId,
    ),
  );
  await service.testConnection(who.scope, actor, c.id);
  return c.id;
}

async function queue(who: Who, connectionId: string, input: Record<string, unknown>) {
  const { callId } = await inTx(who, (tx) =>
    service.call(tx, connectionId, 'echo', input, { idempotencyKey: randomUUID() }),
  );
  return callId;
}

async function recorderConnection(who: Who): Promise<string> {
  const c = await inTx(who, (tx) =>
    service.createConnection(
      tx,
      { adapterKey: 'recorder', name: `Rec ${randomUUID()}`, config: {} },
      who.userId,
    ),
  );
  await service.testConnection(who.scope, actor, c.id);
  return c.id;
}

async function queueOp(who: Who, connectionId: string, operation: string, input: unknown) {
  const { callId } = await inTx(who, (tx) =>
    service.call(tx, connectionId, operation, input, { idempotencyKey: randomUUID() }),
  );
  return callId;
}

async function callRow(id: string): Promise<Record<string, unknown>> {
  const { rows } = await ownerPool.query('SELECT * FROM app.integration_calls WHERE id = $1', [id]);
  return rows[0] as Record<string, unknown>;
}

async function connectionRow(id: string): Promise<Record<string, unknown>> {
  const { rows } = await ownerPool.query(
    'SELECT * FROM app.integration_connections WHERE id = $1',
    [id],
  );
  return rows[0] as Record<string, unknown>;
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
  registry.register(recorderAdapter);
  service = new IntegrationsService(db, tenants, registry, secrets, new AuditService(db));
  runner = new IntegrationCallRunner(
    db,
    registry,
    secrets,
    notify as unknown as NotifyService,
    alerts as unknown as AlertsService,
    () => now,
  );
});

beforeEach(() => {
  // Ahead of the database clock, so a call queued with next_attempt_at = now() is due.
  now = new Date(Date.now() + MINUTE);
  notify.notifyRole.mockClear();
  alerts.raise.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await systemPool?.end();
  await testDb?.drop();
});

describe('the runner', () => {
  it('R1 a queued call succeeds and resets the failures', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    await inTx(a, (tx) =>
      tx
        .update(integrationConnections)
        .set({ consecutiveFailures: 3 })
        .where(eq(integrationConnections.id, connectionId)),
    );
    const callId = await queue(a, connectionId, { a: 1, ref: 'r1' });
    await expect(runner.runTenant(a.scope)).resolves.toMatchObject({
      claimed: 1,
      succeeded: 1,
      retried: 0,
      dead: 0,
      counts: { queued: 0, running: 0, succeeded: 1, dead: 0 },
    });
    expect(await callRow(callId)).toMatchObject({
      status: 'succeeded',
      attempts: 1,
      response_summary: { keys: ['a', 'ref'] },
      external_ref: 'r1',
      claimed_at: null,
      error: null,
    });
    const connection = await connectionRow(connectionId);
    expect(connection.consecutive_failures).toBe(0);
    expect(connection.last_ok_at).toBeInstanceOf(Date);
    expect(alerts.raise).not.toHaveBeenCalled();
  });

  it('R2 a retryable failure waits by the back-off, then goes dead at the last attempt', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    const callId = await queue(a, connectionId, { fail: 'retryable' });
    await expect(runner.runTenant(a.scope)).resolves.toMatchObject({ claimed: 1, retried: 1 });
    let row = await callRow(callId);
    expect(row).toMatchObject({ status: 'queued', attempts: 1 });
    expect((row.next_attempt_at as Date).getTime()).toBe(now.getTime() + MINUTE);
    await expect(runner.runTenant(a.scope)).resolves.toMatchObject({ claimed: 0 });
    for (const attempt of [2, 3, 4, 5]) {
      now = new Date((row.next_attempt_at as Date).getTime() + 1000);
      await runner.runTenant(a.scope);
      row = await callRow(callId);
      expect(row.attempts).toBe(attempt);
    }
    expect(row.status).toBe('dead');
    expect(row.finished_at).toBeInstanceOf(Date);
    expect(alerts.raise).toHaveBeenCalledTimes(1);
  });

  it('R3 a permanent failure goes dead at once and alerts', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    const callId = await queue(a, connectionId, { fail: 'permanent', message: 'no' });
    await expect(runner.runTenant(a.scope)).resolves.toMatchObject({ claimed: 1, dead: 1 });
    expect(await callRow(callId)).toMatchObject({
      status: 'dead',
      attempts: 1,
      error: 'echo was asked to fail: no',
    });
    expect(alerts.raise).toHaveBeenCalledTimes(1);
    expect(alerts.raise).toHaveBeenCalledWith(
      a.scope,
      expect.objectContaining({
        rule: 'integrations.dead',
        dedupeKey: `integrations.dead:${callId}`,
      }),
    );
    expect((await connectionRow(connectionId)).consecutive_failures).toBe(1);
  });

  it('R4 a stale running call is reclaimed', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    const stale = new Date(now.getTime() - 11 * MINUTE);
    const retried = await queue(a, connectionId, { a: 1 });
    await ownerPool.query(
      `UPDATE app.integration_calls SET status = 'running', attempts = 1, claimed_at = $2 WHERE id = $1`,
      [retried, stale],
    );
    await runner.runTenant(a.scope);
    expect(await callRow(retried)).toMatchObject({ status: 'succeeded', attempts: 2 });

    const spent = await queue(a, connectionId, { a: 1 });
    await ownerPool.query(
      `UPDATE app.integration_calls SET status = 'running', attempts = 5, claimed_at = $2 WHERE id = $1`,
      [spent, stale],
    );
    const before = (await connectionRow(connectionId)).consecutive_failures as number;
    alerts.raise.mockClear();
    await runner.runTenant(a.scope);
    expect(await callRow(spent)).toMatchObject({
      status: 'dead',
      attempts: 5,
      error: 'runner stopped while running, no attempts left',
    });
    expect((await connectionRow(connectionId)).consecutive_failures).toBe(before + 1);
    expect(alerts.raise).toHaveBeenCalledTimes(1);
    expect(alerts.raise).toHaveBeenCalledWith(
      a.scope,
      expect.objectContaining({ dedupeKey: `integrations.dead:${spent}` }),
    );
  });

  it('R5 ten dead calls in a row move the connection to error and tell the Founder', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a, 'Payments');
    for (let i = 0; i < 10; i += 1) await queue(a, connectionId, { fail: 'permanent' });
    await expect(runner.runTenant(a.scope)).resolves.toMatchObject({ claimed: 10, dead: 10 });
    const connection = await connectionRow(connectionId);
    expect(connection).toMatchObject({ status: 'error', consecutive_failures: 10 });
    expect(notify.notifyRole).toHaveBeenCalledTimes(1);
    expect(notify.notifyRole).toHaveBeenCalledWith(
      expect.anything(),
      'founder',
      expect.objectContaining({
        title: 'Connection needs attention',
        body: 'Payments: 10 calls in a row failed.',
        link: `/settings/integrations/connections/${connectionId}`,
      }),
    );
    expect(alerts.raise).toHaveBeenCalledTimes(11);
    expect(alerts.raise).toHaveBeenCalledWith(
      a.scope,
      expect.objectContaining({
        message: 'Connection Payments moved to error: 10 calls in a row failed.',
      }),
    );
  });

  it('R7 a reclaimed call reaches the adapter with the same callId (design review R1)', async () => {
    const a = await newTenant();
    const c = await inTx(a, (tx) =>
      service.createConnection(tx, { adapterKey: 'recorder', name: 'Rec', config: {} }, a.userId),
    );
    await service.testConnection(a.scope, actor, c.id);
    const { callId } = await inTx(a, (tx) =>
      service.call(tx, c.id, 'record', {}, { idempotencyKey: 'r7' }),
    );
    seenCallIds.length = 0;
    await runner.runTenant(a.scope);
    // A runner that crashed mid-call: the claim goes stale and another pass reclaims it.
    await ownerPool.query(
      `UPDATE app.integration_calls SET status = 'running', claimed_at = $2 WHERE id = $1`,
      [callId, new Date(now.getTime() - 11 * MINUTE)],
    );
    await runner.runTenant(a.scope);
    expect(seenCallIds).toEqual([callId, callId]);
  });

  it('R8 with no keyring the job fails and no call is used up (L3 review)', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    const callId = await queue(a, connectionId, { a: 1 });
    const keyless = new IntegrationCallRunner(
      db,
      new AdapterRegistry(),
      new IntegrationSecrets({} as unknown as CoreConfig),
      notify as unknown as NotifyService,
      alerts as unknown as AlertsService,
      () => now,
    );
    await expect(keyless.runTenant(a.scope)).rejects.toThrow(
      'integrations: FIELD_ENC_KEYS is not set in this process',
    );
    expect(await callRow(callId)).toMatchObject({ status: 'queued', attempts: 0 });
  });

  it('R9 a claimed call that another runner marked dead is not sent (L3 review)', async () => {
    const a = await newTenant();
    const connectionId = await recorderConnection(a);
    const both = [
      await queueOp(a, connectionId, 'record', {}),
      await queueOp(a, connectionId, 'record', {}),
    ];
    seenCallIds.length = 0;
    // While one call runs, another runner's sweep takes the other.
    let other: string | undefined;
    onRecord = async () => {
      onRecord = undefined;
      other = both.find((id) => id !== seenCallIds[0]);
      await ownerPool.query(
        `UPDATE app.integration_calls SET status = 'dead', claimed_at = NULL WHERE id = $1`,
        [other],
      );
    };
    try {
      await expect(runner.runTenant(a.scope)).resolves.toMatchObject({ claimed: 2, retried: 1 });
    } finally {
      onRecord = undefined;
    }
    expect(seenCallIds).toHaveLength(1);
    expect((await callRow(other!)).status).toBe('dead');
  });

  it('R10 a call whose batch outlived the lease still runs once, under a renewed claim (L3 re-review)', async () => {
    const a = await newTenant();
    const connectionId = await recorderConnection(a);
    const both = [
      await queueOp(a, connectionId, 'record', {}),
      await queueOp(a, connectionId, 'record', {}),
    ];
    seenCallIds.length = 0;
    const claimedAt = now;
    // The first call takes longer than the lease; nobody reclaimed the second meanwhile.
    let renewedAt: unknown;
    onRecord = async () => {
      if (seenCallIds.length === 1) {
        now = new Date(claimedAt.getTime() + 11 * MINUTE);
        return;
      }
      onRecord = undefined;
      renewedAt = (await callRow(seenCallIds[1]!)).claimed_at;
    };
    try {
      await expect(runner.runTenant(a.scope)).resolves.toMatchObject({ claimed: 2, retried: 2 });
    } finally {
      onRecord = undefined;
    }
    expect([...seenCallIds].sort()).toEqual([...both].sort());
    // The second call was sent under a claim renewed at its own start, not the batch's.
    expect((renewedAt as Date).getTime()).toBe(claimedAt.getTime() + 11 * MINUTE);
    for (const id of both) {
      expect(await callRow(id)).toMatchObject({ status: 'queued', attempts: 1 });
      // The back-off counts from when the call ended, so an immediate sweep sends neither again.
      expect(((await callRow(id)).next_attempt_at as Date).getTime()).toBe(now.getTime() + MINUTE);
    }
    await expect(runner.runTenant(a.scope)).resolves.toMatchObject({ claimed: 0 });
  });

  it('R11 a clock that stepped back does not shorten a lease (L3 re-review 2)', async () => {
    const a = await newTenant();
    const connectionId = await recorderConnection(a);
    const callId = await queueOp(a, connectionId, 'record', {});
    const claimedAt = now;
    let claimedDuringSend: unknown;
    onRecord = async () => {
      onRecord = undefined;
      claimedDuringSend = (await callRow(callId)).claimed_at;
    };
    // The clock steps back 11 minutes between the batch claim and the renewal.
    const clock = vi
      .fn<() => Date>()
      .mockReturnValueOnce(claimedAt)
      .mockReturnValue(new Date(claimedAt.getTime() - 11 * MINUTE));
    const skewed = new IntegrationCallRunner(
      db,
      registry,
      secrets,
      notify as unknown as NotifyService,
      alerts as unknown as AlertsService,
      clock,
    );
    try {
      await expect(skewed.runTenant(a.scope)).resolves.toMatchObject({ claimed: 1, retried: 1 });
    } finally {
      onRecord = undefined;
    }
    expect((claimedDuringSend as Date).getTime()).toBe(claimedAt.getTime());
    // The retry waits from the preserved claim, not from the clock that stepped back.
    expect(((await callRow(callId)).next_attempt_at as Date).getTime()).toBe(
      claimedAt.getTime() + MINUTE,
    );
  });

  it('R6 the runner touches only its tenant', async () => {
    const a = await newTenant();
    const b = await newTenant();
    const mine = await queue(a, await activeConnection(a), { a: 1 });
    const theirs = await queue(b, await activeConnection(b), { a: 1 });
    await runner.runTenant(a.scope);
    expect((await callRow(mine)).status).toBe('succeeded');
    expect(await callRow(theirs)).toMatchObject({ status: 'queued', attempts: 0 });
  });
});

describe('credentials stay out', () => {
  it('K1 credentials never reach a summary, an error or an audit event', async () => {
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    const callId = await queue(a, connectionId, { fail: 'retryable', message: SECRET });
    await runner.runTenant(a.scope);
    const row = await callRow(callId);
    expect(row.error).toContain('[redacted]');
    expect(row.error).not.toContain(SECRET);
    const calls = await ownerPool.query<{ t: string }>(
      'SELECT row_to_json(c)::text AS t FROM app.integration_calls c WHERE tenant_id = $1',
      [a.scope.tenantId],
    );
    for (const r of calls.rows) expect(r.t).not.toContain(SECRET);
    const events = await ownerPool.query<{ t: string }>(
      'SELECT row_to_json(e)::text AS t FROM audit.audit_events e WHERE tenant_id = $1',
      [a.scope.tenantId],
    );
    expect(events.rows.length).toBeGreaterThan(0);
    for (const r of events.rows) expect(r.t).not.toContain(SECRET);

    // A reference that carries the credential is stored without it (L3 review).
    const refCall = await queue(a, connectionId, { ref: `ref-${SECRET}` });
    await runner.runTenant(a.scope);
    const refRow = await callRow(refCall);
    expect(refRow.status).toBe('succeeded');
    expect(refRow.external_ref).toBe('ref-[redacted]');

    // A provider error quoting the sealed input back keeps the input out (L3 review).
    const rec = await recorderConnection(a);
    const leakCall = await queueOp(a, rec, 'leak', { token: '482913' });
    await runner.runTenant(a.scope);
    const leakRow = await callRow(leakCall);
    expect(leakRow.error).toBe('provider said: bad token [redacted]');
  });

  it('K2 credentials never reach a log line', async () => {
    const spies = (['log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
    const a = await newTenant();
    const connectionId = await activeConnection(a);
    const callId = await queue(a, connectionId, { fail: 'retryable', message: SECRET });
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await runner.runTenant(a.scope);
      const row = await callRow(callId);
      now = new Date((row.next_attempt_at as Date).getTime() + 1000);
    }
    await queue(a, connectionId, { fail: 'permanent', message: SECRET });
    await runner.runTenant(a.scope);
    expect((await callRow(callId)).status).toBe('dead');
    const logged = spies.flatMap((spy): unknown[] => spy.mock.calls.flat());
    expect(logged.length).toBeGreaterThan(0);
    for (const arg of logged) expect(String(arg)).not.toContain(SECRET);
  });

  it('K3 a long error is cut to 2 KiB', async () => {
    const a = await newTenant();
    const callId = await queueOp(a, await recorderConnection(a), 'long', {});
    await runner.runTenant(a.scope);
    expect(((await callRow(callId)).error as string).length).toBe(2048);
  });
});
