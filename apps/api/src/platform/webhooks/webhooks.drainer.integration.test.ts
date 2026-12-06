// Integration test for WebhookDrainer (unit X-S04): a real Postgres from Testcontainers (needs Docker), a fake
// receiver, fake notices and alerts. Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.drainer.integration.test.ts
//
// What must hold: a receiver verifies the signature of a real event; a failure waits 1, 5, 10, 20 minutes; the fifth
// failure is dead, the Founder is told and the operator alerted; the twentieth dead delivery in a row switches the
// webhook off; a refused address or a secret that does not open is a failure that never posts; paused webhooks wait;
// each tenant signs with its own secret; the gauge is filled; a deleted webhook's waiting delivery is ended; a slow
// tenant does not age the next tenant's claims (R-75).
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import {
  createStaffUser,
  createTenantWithEntity,
  webhookDeliveries,
  webhookSubscriptions,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import { type CoreConfig, FieldKeyring } from '../config/config';
import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, type TxScope, UNAUDITED_WRITE, withTx } from '../db/tx';
import { EventsService } from '../events/events.service';
import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import type { PinnedAnswer } from '../net/pinned-https';
import { MetricsService } from '../obs/metrics.service';
import { WebhookDrainer, type WebhookRowsMetric } from './webhooks.drainer';
import { WebhooksMetrics } from './webhooks.metrics';
import type { WebhookGuard, WebhookOutbound, WebhookPost } from './webhooks.outbound';
import { WebhookSecretBox } from './webhooks.secret';
import { verifyWebhookSignature } from './webhooks.signer';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = '0123456789abcdef'.repeat(4);
const T0 = new Date('2026-01-01T00:00:00Z');
const MINUTE = 60_000;
const PAYLOAD = {
  requestId: randomUUID(),
  documentType: 'test_memo',
  documentId: randomUUID(),
  outcome: 'approved',
};

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let tenants: TenantRunner;
let audit: AuditService;
let box: WebhookSecretBox;
let events: EventsService;

interface Who {
  scope: TxScope;
  userId: string;
}
let A: Who;

let now = T0;
const clock = () => now;
const guard = vi.fn<WebhookGuard>(() =>
  Promise.resolve({ hostname: 'receiver.example', address: '93.184.216.34' }),
);
const answer204 = (): Promise<PinnedAnswer> => Promise.resolve({ status: 204, bodyText: '' });
const post = vi.fn<WebhookPost>(answer204);
const outbound: WebhookOutbound = { guard, post };
const received = (call: Parameters<WebhookPost>) => ({ body: call[2], headers: call[4] });
const notify = { notifyRole: vi.fn().mockResolvedValue(undefined) };
const alerts = { raise: vi.fn().mockResolvedValue({ sent: true }) };
const metrics: WebhookRowsMetric = { setRows: vi.fn() };

function drainerWith(rows: WebhookRowsMetric = metrics): WebhookDrainer {
  return new WebhookDrainer(tenants, outbound, box, clock, audit, rows, notify, alerts);
}

async function newTenant(): Promise<Who> {
  const t = await createTenantWithEntity(appPool);
  const scope = { tenantId: t.tenantId, organizationId: t.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scope, idpOrgId: t.idpOrgId });
  return { scope, userId };
}

async function publish(scope: TxScope): Promise<string> {
  const { id } = await withTx(db, scope, systemActor('webhooks-test'), (tx) =>
    events.publish(tx, { type: 'approval.decided', entityId: randomUUID(), payload: PAYLOAD }),
  );
  return id;
}

async function addSub(
  who: Who,
  overrides: Partial<typeof webhookSubscriptions.$inferInsert> & { secret?: string } = {},
): Promise<string> {
  const id = randomUUID();
  const { secret, ...rest } = overrides;
  await withTx(db, who.scope, systemActor('webhooks-test'), async (tx) => {
    await tx.insert(webhookSubscriptions).values({
      id,
      tenantId: who.scope.tenantId,
      organizationId: who.scope.organizationId,
      name: `hook-${randomUUID()}`,
      url: 'https://receiver.example/hooks',
      secretCiphertext: box.seal(id, secret ?? SECRET),
      eventTypes: ['approval.decided'],
      createdBy: who.userId,
      ...rest,
    });
  });
  return id;
}

async function addDelivery(
  scope: TxScope,
  subscriptionId: string,
  eventId: string,
  overrides: Partial<typeof webhookDeliveries.$inferInsert> = {},
): Promise<string> {
  const id = randomUUID();
  await withTx(
    db,
    scope,
    systemActor('webhooks-test'),
    async (tx) => {
      await tx.insert(webhookDeliveries).values({
        id,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        subscriptionId,
        eventId,
        nextAttemptAt: T0,
        ...overrides,
      });
    },
    UNAUDITED_WRITE,
  );
  return id;
}

async function rowOf(id: string) {
  const { rows } = await ownerPool.query<{
    status: string;
    attempts: number;
    next_attempt_at: Date;
    claimed_at: Date | null;
    response_status: number | null;
    last_error: string | null;
    delivered_at: Date | null;
  }>('SELECT * FROM app.webhook_deliveries WHERE id = $1', [id]);
  const row = rows[0];
  if (row === undefined) throw new Error(`no delivery ${id}`);
  return row;
}

async function subRowOf(id: string) {
  const { rows } = await ownerPool.query<{
    status: string;
    consecutive_failures: number;
    disabled_reason: string | null;
    version: number;
    name: string;
  }>('SELECT * FROM app.webhook_subscriptions WHERE id = $1', [id]);
  const row = rows[0];
  if (row === undefined) throw new Error(`no webhook ${id}`);
  return row;
}

/** A due delivery of a fresh event to a fresh webhook of `who`. */
async function dueDelivery(
  who: Who,
  sub: Partial<typeof webhookSubscriptions.$inferInsert> & { secret?: string } = {},
  delivery: Partial<typeof webhookDeliveries.$inferInsert> = {},
) {
  const subId = await addSub(who, sub);
  const eventId = await publish(who.scope);
  const id = await addDelivery(who.scope, subId, eventId, delivery);
  return { subId, eventId, id };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 10 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
  tenants = new TenantRunner(db);
  audit = new AuditService(db);
  const ring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
  box = new WebhookSecretBox({ FIELD_ENC_KEYS: ring } as unknown as CoreConfig);
  events = new EventsService();
  A = await newTenant();
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  await ownerPool.query('DELETE FROM app.webhook_deliveries');
  now = T0;
  guard.mockClear();
  post.mockReset();
  post.mockImplementation(answer204);
  notify.notifyRole.mockClear();
  alerts.raise.mockClear();
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WebhookDrainer', () => {
  it('D1 a receiver verifies the signature of a real event', async () => {
    const { subId, eventId, id } = await dueDelivery(A, { consecutiveFailures: 3 });
    await drainerWith().drainOnce();
    expect(post).toHaveBeenCalledTimes(1);
    const [call] = post.mock.calls;
    if (call === undefined) throw new Error('no post');
    const { body, headers } = received(call);
    expect(
      verifyWebhookSignature(
        SECRET,
        headers['X-BOS-Signature'] ?? '',
        body,
        Math.floor(T0.getTime() / 1000),
      ),
    ).toBe(true);
    expect(headers['X-BOS-Event']).toBe('approval.decided');
    expect(headers['X-BOS-Delivery']).toBe(id);
    expect(JSON.parse(body)).toMatchObject({
      id: eventId,
      entityType: 'approval_request',
      payload: PAYLOAD,
    });
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: 'delivered',
      attempts: 1,
      response_status: 204,
      claimed_at: null,
    });
    expect(row.delivered_at).not.toBeNull();
    expect((await subRowOf(subId)).consecutive_failures).toBe(0);
  });

  it('D2 a failure waits one minute and keeps the answer', async () => {
    post.mockImplementation(() => Promise.resolve({ status: 503, bodyText: 'busy' }));
    const { id } = await dueDelivery(A);
    const drainer = drainerWith();
    await drainer.drainOnce();
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: 'pending',
      attempts: 1,
      last_error: 'Receiver answered 503: busy',
      response_status: 503,
    });
    expect(row.next_attempt_at.getTime()).toBe(T0.getTime() + MINUTE);
    await expect(drainer.drainOnce()).resolves.toMatchObject({ claimed: 0 });
  });

  it('D3 the fifth failure is dead, the Founder is told, the operator is alerted', async () => {
    post.mockImplementation(() => Promise.resolve({ status: 503, bodyText: '' }));
    const { subId, id } = await dueDelivery(A);
    const drainer = drainerWith();
    const waits: number[] = [];
    let result = await drainer.drainOnce();
    for (let call = 2; call <= 5; call += 1) {
      const next = (await rowOf(id)).next_attempt_at;
      waits.push((next.getTime() - now.getTime()) / MINUTE);
      now = next;
      result = await drainer.drainOnce();
    }
    expect(waits).toEqual([1, 5, 10, 20]);
    expect(await rowOf(id)).toMatchObject({ status: 'dead', attempts: 5 });
    const { name } = await subRowOf(subId);
    expect(notify.notifyRole).toHaveBeenCalledTimes(1);
    expect(notify.notifyRole).toHaveBeenCalledWith(expect.anything(), 'founder', {
      title: 'Webhook delivery failed',
      body: `${name}: approval.decided could not be delivered after 5 tries.`,
      link: `/settings/integrations/webhooks/${subId}`,
      dedupeKey: `webhook.dead:${id}`,
    });
    expect(alerts.raise).toHaveBeenCalledTimes(1);
    expect(alerts.raise).toHaveBeenCalledWith(
      A.scope,
      expect.objectContaining({ rule: 'webhooks.dead', dedupeKey: `webhooks.dead:${id}` }),
    );
    expect((await subRowOf(subId)).consecutive_failures).toBe(1);
    expect(result).toMatchObject({ dead: 1 });
  });

  it('D4 the twentieth dead delivery in a row switches the webhook off', async () => {
    post.mockImplementation(() => Promise.resolve({ status: 503, bodyText: '' }));
    const { subId, id } = await dueDelivery(A, { consecutiveFailures: 19 }, { attempts: 4 });
    const result = await drainerWith().drainOnce();
    const sub = await subRowOf(subId);
    expect(sub).toMatchObject({
      status: 'disabled',
      disabled_reason: 'Switched off after 20 deliveries in a row failed.',
      version: 2,
      consecutive_failures: 20,
    });
    const { rows } = await ownerPool.query<{ actor_id: string }>(
      `SELECT actor_id FROM audit.audit_events
       WHERE entity_id = $1 AND action = 'webhooks.subscription.auto_disabled'`,
      [subId],
    );
    expect(rows.map((r) => r.actor_id)).toEqual(['system:webhooks.deliver']);
    expect(notify.notifyRole).toHaveBeenCalledWith(
      expect.anything(),
      'founder',
      expect.objectContaining({
        body: `${sub.name} failed 20 times in a row and was switched off.`,
        dedupeKey: `webhook.disabled:${subId}:${id}`,
      }),
    );
    expect(result).toMatchObject({ disabled: 1 });
  });

  it('D5 an address that now resolves privately counts as a failure and is never posted', async () => {
    const refused = 'outbound URL refused: the host resolves to a non-public address';
    guard.mockRejectedValueOnce(new OutboundUrlRefusedError(refused));
    const { id } = await dueDelivery(A);
    await drainerWith().drainOnce();
    expect(post).not.toHaveBeenCalled();
    expect(await rowOf(id)).toMatchObject({
      status: 'pending',
      last_error: refused,
      response_status: null,
    });
  });

  it('D6 deliveries of a paused webhook wait', async () => {
    const { subId, id } = await dueDelivery(A, { status: 'paused' });
    const drainer = drainerWith();
    await drainer.drainOnce();
    expect(await rowOf(id)).toMatchObject({ status: 'pending', attempts: 0 });
    // Through withTx, not the owner pool: the audit trigger refuses a write with no actor.
    await withTx(db, A.scope, systemActor('webhooks-test'), async (tx) => {
      await tx
        .update(webhookSubscriptions)
        .set({ status: 'active' })
        .where(eq(webhookSubscriptions.id, subId));
    });
    await drainer.drainOnce();
    expect((await rowOf(id)).status).toBe('delivered');
  });

  it("D7 each tenant's deliveries go out signed with that tenant's secret", async () => {
    const B = await newTenant();
    const OTHER = 'f'.repeat(64);
    const a = await dueDelivery(A);
    const b = await dueDelivery(B, { secret: OTHER });
    await drainerWith().drainOnce();
    expect(post).toHaveBeenCalledTimes(2);
    expect(
      new Set(post.mock.calls.map((call) => received(call).headers['X-BOS-Delivery'])),
    ).toEqual(new Set([a.id, b.id]));
    const t = Math.floor(T0.getTime() / 1000);
    for (const call of post.mock.calls) {
      const { body, headers } = received(call);
      const signature = headers['X-BOS-Signature'] ?? '';
      const [own, other] = headers['X-BOS-Delivery'] === a.id ? [SECRET, OTHER] : [OTHER, SECRET];
      expect([a.id, b.id]).toContain(headers['X-BOS-Delivery']);
      expect(verifyWebhookSignature(own, signature, body, t)).toBe(true);
      expect(verifyWebhookSignature(other, signature, body, t)).toBe(false);
    }
  });

  it('D8 a secret that does not open is a failure with a fixed text', async () => {
    const { subId, id } = await dueDelivery(A);
    await withTx(db, A.scope, systemActor('webhooks-test'), async (tx) => {
      await tx
        .update(webhookSubscriptions)
        .set({ secretCiphertext: box.seal(randomUUID(), SECRET) })
        .where(eq(webhookSubscriptions.id, subId));
    });
    await drainerWith().drainOnce();
    expect(post).not.toHaveBeenCalled();
    const row = await rowOf(id);
    expect(row.status).toBe('pending');
    expect(row.last_error).toMatch(/^field-cipher: /);
  });

  it('D9 fills the delivery gauge', async () => {
    const metricsService = new MetricsService();
    const subId = await addSub(A);
    await addDelivery(A.scope, subId, await publish(A.scope), {
      status: 'delivered',
      attempts: 1,
      deliveredAt: T0,
    });
    await addDelivery(A.scope, subId, await publish(A.scope), {
      nextAttemptAt: new Date(T0.getTime() + 60 * MINUTE),
    });
    await drainerWith(new WebhooksMetrics(metricsService)).drainOnce();
    const text = await metricsService.registry.metrics();
    expect(text).toContain('webhook_deliveries_rows{status="delivered"} 1');
    expect(text).toContain('webhook_deliveries_rows{status="pending"} 1');
  });

  it('D10 a waiting delivery of a deleted webhook is ended, not sent', async () => {
    const { subId, id } = await dueDelivery(A);
    await withTx(db, A.scope, systemActor('webhooks-test'), async (tx) => {
      await tx
        .update(webhookSubscriptions)
        .set({ deletedAt: new Date() })
        .where(eq(webhookSubscriptions.id, subId));
    });
    await drainerWith().drainOnce();
    expect(post).not.toHaveBeenCalled();
    expect(await rowOf(id)).toMatchObject({
      status: 'dead',
      last_error: 'The webhook was deleted before this delivery was sent.',
    });
    expect(notify.notifyRole).not.toHaveBeenCalled();
    expect(alerts.raise).not.toHaveBeenCalled();
  });

  it('D12 a waiting delivery of an event type the webhook dropped is ended, not sent', async () => {
    const { subId, id } = await dueDelivery(A);
    // After the fan-out the webhook stops listening to approval.decided (review finding: payload disclosure).
    // webhook.test is not subscribable, so the webhook lists none of the event's types; the database allows it.
    await withTx(db, A.scope, systemActor('webhooks-test'), async (tx) => {
      await tx
        .update(webhookSubscriptions)
        .set({ eventTypes: ['webhook.test'] })
        .where(eq(webhookSubscriptions.id, subId));
    });
    await drainerWith().drainOnce();
    expect(post).not.toHaveBeenCalled();
    expect(await rowOf(id)).toMatchObject({
      status: 'dead',
      last_error: 'The webhook stopped listening to this event type before this delivery was sent.',
    });
    expect(notify.notifyRole).not.toHaveBeenCalled();
    expect(alerts.raise).not.toHaveBeenCalled();
    expect((await subRowOf(subId)).consecutive_failures).toBe(0);
  });

  it('D13 a type dropped between the claim and the read ends the row without a failure', async () => {
    // A trigger drops the type inside the claim statement, so the detail read that follows sees the edit.
    await ownerPool.query(`
      CREATE FUNCTION app.x_s04_test_drop_type() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status = 'pending' AND NEW.status = 'sending' THEN
          UPDATE app.webhook_subscriptions SET event_types = ARRAY['webhook.test']
          WHERE tenant_id = NEW.tenant_id AND id = NEW.subscription_id;
        END IF;
        RETURN NEW;
      END $$`);
    await ownerPool.query(`
      CREATE TRIGGER x_s04_test_drop_type AFTER UPDATE ON app.webhook_deliveries
      FOR EACH ROW EXECUTE FUNCTION app.x_s04_test_drop_type()`);
    try {
      // The last attempt of a webhook one failure away from being switched off.
      const { subId, id } = await dueDelivery(A, { consecutiveFailures: 19 }, { attempts: 4 });
      await drainerWith().drainOnce();
      expect(post).not.toHaveBeenCalled();
      expect(await rowOf(id)).toMatchObject({
        status: 'dead',
        claimed_at: null,
        last_error:
          'The webhook stopped listening to this event type before this delivery was sent.',
      });
      expect(await subRowOf(subId)).toMatchObject({ status: 'active', consecutive_failures: 19 });
      expect(notify.notifyRole).not.toHaveBeenCalled();
      expect(alerts.raise).not.toHaveBeenCalled();
    } finally {
      await ownerPool.query('DROP TRIGGER x_s04_test_drop_type ON app.webhook_deliveries');
      await ownerPool.query('DROP FUNCTION app.x_s04_test_drop_type()');
    }
  });

  it("D11 a slow tenant does not age the next tenant's claims (R-75)", async () => {
    const B = await newTenant();
    await dueDelivery(A);
    await dueDelivery(B);
    // The first send takes 11 minutes, longer than the stale-claim time. Each send records its own row's claim.
    const claims: number[] = [];
    post.mockImplementation(async (...args) => {
      const deliveryId = args[4]['X-BOS-Delivery'] ?? '';
      const { rows } = await ownerPool.query<{ claimed_at: Date }>(
        'SELECT claimed_at FROM app.webhook_deliveries WHERE id = $1',
        [deliveryId],
      );
      claims.push(rows[0]?.claimed_at.getTime() ?? Number.NaN);
      now = new Date(now.getTime() + 11 * MINUTE);
      return { status: 204, bodyText: '' };
    });
    await drainerWith().drainOnce();
    expect(claims).toEqual([T0.getTime(), T0.getTime() + 11 * MINUTE]);
  });
});
