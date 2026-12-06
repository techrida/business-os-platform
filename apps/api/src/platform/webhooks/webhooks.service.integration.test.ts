// Integration test for WebhooksService (unit X-S04): a real Postgres from Testcontainers (needs Docker), a fake
// caller and a fake receiver. Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.service.integration.test.ts
//
// What must hold: the secret is shown once and stored sealed; a refused address stores nothing; names are unique
// among live webhooks; a change needs the current version; resume sends a test first; a test stores no delivery;
// delete ends waiting deliveries; the delivery log pages and stays inside the entity; a replay is a new, audited row;
// another tenant sees and changes nothing.
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { DomainEventEnvelopeSchema } from '@bos/contracts';
import {
  createStaffUser,
  createTenantWithEntity,
  webhookDeliveries,
  webhookSubscriptions,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  ConflictException,
  type HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import { type CoreConfig, FieldKeyring } from '../config/config';
import type { Db } from '../db/db.module';
import { systemActor, type TxScope, UNAUDITED_WRITE, withTx } from '../db/tx';
import { EventsService } from '../events/events.service';
import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import type { PinnedAnswer } from '../net/pinned-https';
import type { WebhookOutbound } from './webhooks.outbound';
import { WebhookSecretBox } from './webhooks.secret';
import { WebhooksService } from './webhooks.service';
import { verifyWebhookSignature } from './webhooks.signer';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = '0123456789abcdef'.repeat(4);
const T0 = new Date('2026-01-01T00:00:00Z');
const MINUTE = 60_000;
const URL_TEXT = 'https://receiver.example/hooks';

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let audit: AuditService;
let box: WebhookSecretBox;
let events: EventsService;
let service: WebhooksService;

interface Who {
  scope: TxScope;
  userId: string;
}

let me: Who;
const caller = {
  current: () => ({
    scope: me.scope,
    actor: { kind: 'user' as const, id: me.userId, correlationId: 'test-corr' },
  }),
};

const guard = vi.fn(() =>
  Promise.resolve({ hostname: 'receiver.example', address: '93.184.216.34' }),
);
const post = vi.fn((): Promise<PinnedAnswer> => Promise.resolve({ status: 204, bodyText: '' }));
const outbound: WebhookOutbound = { guard, post };
const received = (call: unknown[]) => ({
  body: call[2] as string,
  headers: call[4] as Record<string, string>,
});
const clock = () => T0;

/** A new tenant with its default entity and one staff user, so each test's lists are exact. */
async function newTenant(): Promise<Who> {
  const t = await createTenantWithEntity(appPool);
  const scope = { tenantId: t.tenantId, organizationId: t.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scope, idpOrgId: t.idpOrgId });
  return { scope, userId };
}

/** A second legal entity of `who`'s tenant, with the same user. */
async function secondEntity(who: Who): Promise<Who> {
  const id = randomUUID();
  await withTx(db, who.scope, systemActor('webhooks-test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${who.scope.tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
    ),
  );
  return { scope: { tenantId: who.scope.tenantId, organizationId: id }, userId: who.userId };
}

async function publish(scope: TxScope): Promise<string> {
  const { id } = await withTx(db, scope, systemActor('webhooks-test'), (tx) =>
    events.publish(tx, {
      type: 'approval.decided',
      entityId: randomUUID(),
      payload: {
        requestId: randomUUID(),
        documentType: 'test_memo',
        documentId: randomUUID(),
        outcome: 'approved',
      },
    }),
  );
  return id;
}

async function addSub(
  who: Who,
  overrides: Partial<typeof webhookSubscriptions.$inferInsert> = {},
): Promise<string> {
  const id = randomUUID();
  await withTx(db, who.scope, systemActor('webhooks-test'), async (tx) => {
    await tx.insert(webhookSubscriptions).values({
      id,
      tenantId: who.scope.tenantId,
      organizationId: who.scope.organizationId,
      name: `hook-${randomUUID()}`,
      url: URL_TEXT,
      secretCiphertext: box.seal(id, SECRET),
      eventTypes: ['approval.decided'],
      createdBy: who.userId,
      ...overrides,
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
  const { rows } = await ownerPool.query<Record<string, unknown>>(
    'SELECT * FROM app.webhook_deliveries WHERE id = $1',
    [id],
  );
  return rows[0];
}

async function subRowOf(id: string) {
  const { rows } = await ownerPool.query<Record<string, unknown>>(
    'SELECT * FROM app.webhook_subscriptions WHERE id = $1',
    [id],
  );
  return rows[0];
}

/** The `code` of an HttpException's body. */
function codeOf(error: unknown): unknown {
  return ((error as HttpException).getResponse() as { code?: unknown }).code;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 10 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
  audit = new AuditService(db);
  const ring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
  box = new WebhookSecretBox({ FIELD_ENC_KEYS: ring } as unknown as CoreConfig);
  events = new EventsService();
  service = new WebhooksService(
    db,
    caller,
    audit,
    box,
    outbound,
    clock,
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  me = await newTenant();
  guard.mockClear();
  post.mockClear();
  post.mockImplementation(() => Promise.resolve({ status: 204, bodyText: '' }));
});

describe('WebhooksService', () => {
  it('V1 adding a webhook returns its secret once and stores it sealed', async () => {
    const created = await service.create({
      name: 'ERP',
      url: URL_TEXT,
      eventTypes: ['approval.decided'],
    });
    expect(created.secret).toMatch(/^[0-9a-f]{64}$/);
    const stored = await subRowOf(created.subscription.id);
    expect(box.open(created.subscription.id, stored?.secret_ciphertext as Buffer)).toBe(
      created.secret,
    );
    const items = await service.list();
    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty('secret');
    expect(items[0]).not.toHaveProperty('secretCiphertext');
    expect(items[0]).toMatchObject({ status: 'active', version: 1, lastDelivery: null });
  });

  it('V2 a private address is refused before anything is stored', async () => {
    guard.mockRejectedValueOnce(
      new OutboundUrlRefusedError(
        'outbound URL refused: the host resolves to a non-public address',
      ),
    );
    const error = await rejection(
      service.create({ name: 'ERP', url: 'https://10.0.0.1/x', eventTypes: ['approval.decided'] }),
    );
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect((error as HttpException).getResponse()).toMatchObject({
      details: { rule: 'outbound_url_refused' },
    });
    await expect(service.list()).resolves.toEqual([]);

    const id = await addSub(me, { name: 'Kept' });
    guard.mockRejectedValueOnce(new OutboundUrlRefusedError('outbound URL refused: not https'));
    await expect(
      service.update(id, { version: 1, url: 'https://10.0.0.1/x' }, 'k'),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect((await subRowOf(id))?.url).toBe(URL_TEXT);
  });

  it('V3 names are unique per entity among live webhooks', async () => {
    const body = { name: 'ERP', url: URL_TEXT, eventTypes: ['approval.decided'] };
    const first = await service.create(body);
    const error = await rejection(service.create(body));
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as Error).message).toBe('A webhook with this name already exists');
    await service.remove(first.subscription.id, 'k1');
    await expect(service.create(body)).resolves.toMatchObject({
      subscription: { name: 'ERP' },
    });
  });

  it('V4 a change needs the current version', async () => {
    const { subscription } = await service.create({
      name: 'ERP',
      url: URL_TEXT,
      eventTypes: ['approval.decided'],
    });
    const changed = await service.update(subscription.id, { version: 1, name: 'ERP 2' }, 'k1');
    expect(changed).toMatchObject({ name: 'ERP 2', version: 2 });
    const stale = await rejection(
      service.update(subscription.id, { version: 1, name: 'ERP 3' }, 'k2'),
    );
    // updateVersioned's 409; the error-body filter answers it with code `conflict`.
    expect(stale).toBeInstanceOf(ConflictException);
    expect((stale as Error).message).toBe(
      'This record was changed by someone else; reload it and try again',
    );
    await expect(
      service.update(subscription.id, { version: 1, name: 'ERP 2' }, 'k1'),
    ).resolves.toMatchObject({ name: 'ERP 2', version: 2 });
  });

  it('V5 resume asks for a test delivery first', async () => {
    const id = await addSub(me, { status: 'paused', consecutiveFailures: 7 });
    post.mockImplementation(() => Promise.resolve({ status: 500, bodyText: '' }));
    const failed = await rejection(service.update(id, { version: 1, status: 'active' }, 'k1'));
    expect(codeOf(failed)).toBe('webhook_test_failed');
    expect((failed as HttpException).getStatus()).toBe(409);
    expect((await subRowOf(id))?.status).toBe('paused');

    post.mockImplementation(() => Promise.resolve({ status: 204, bodyText: '' }));
    const resumed = await service.update(id, { version: 1, status: 'active' }, 'k2');
    expect(resumed).toMatchObject({
      status: 'active',
      consecutiveFailures: 0,
      disabledReason: null,
    });
    const { rows } = await ownerPool.query<{ meta: { reason: string; ok: boolean } }>(
      `SELECT meta FROM audit.audit_events WHERE entity_id = $1 AND action = 'webhooks.subscription.test'
       ORDER BY seq`,
      [id],
    );
    expect(rows.map((r) => [r.meta.reason, r.meta.ok])).toEqual([
      ['resume', false],
      ['resume', true],
    ]);
  });

  it('V6 a test delivery is signed, recorded, and stores no delivery', async () => {
    const { subscription, secret } = await service.create({
      name: 'ERP',
      url: URL_TEXT,
      eventTypes: ['approval.decided'],
    });
    await expect(service.sendTest(subscription.id)).resolves.toMatchObject({
      ok: true,
      responseStatus: 204,
      error: null,
    });
    expect(post).toHaveBeenCalledTimes(1);
    const { body, headers } = received(post.mock.calls[0] as unknown[]);
    expect(headers['X-BOS-Event']).toBe('webhook.test');
    expect(headers['X-BOS-Delivery']).toBe('test');
    const envelope = DomainEventEnvelopeSchema.parse(JSON.parse(body));
    expect(envelope).toMatchObject({
      type: 'webhook.test',
      entityId: subscription.id,
      payload: { message: 'Test delivery from Business OS' },
    });
    expect(
      verifyWebhookSignature(
        secret,
        headers['X-BOS-Signature'] ?? '',
        body,
        Math.floor(T0.getTime() / 1000),
      ),
    ).toBe(true);
    const { rows } = await ownerPool.query(
      'SELECT 1 FROM app.webhook_deliveries WHERE subscription_id = $1',
      [subscription.id],
    );
    expect(rows).toHaveLength(0);

    post.mockImplementation(() => Promise.resolve({ status: 500, bodyText: 'nope' }));
    await expect(service.sendTest(subscription.id)).resolves.toMatchObject({
      ok: false,
      responseStatus: 500,
      error: 'Receiver answered 500: nope',
    });
  });

  it('V7 delete hides the webhook and ends its waiting deliveries', async () => {
    const id = await addSub(me);
    const pending = await addDelivery(me.scope, id, await publish(me.scope));
    const delivered = await addDelivery(me.scope, id, await publish(me.scope), {
      status: 'delivered',
      attempts: 1,
      deliveredAt: T0,
      responseStatus: 204,
    });
    const deliveredBefore = await rowOf(delivered);

    await service.remove(id, 'k1');
    expect((await service.list()).map((s) => s.id)).not.toContain(id);
    expect((await subRowOf(id))?.deleted_at).not.toBeNull();
    expect(await rowOf(pending)).toMatchObject({
      status: 'dead',
      last_error: 'The webhook was deleted before this delivery was sent.',
    });
    expect(await rowOf(delivered)).toEqual(deliveredBefore);
    await expect(service.remove(id, 'k2')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('V8 the delivery log pages, filters and stays inside the entity', async () => {
    const id = await addSub(me);
    await addDelivery(me.scope, id, await publish(me.scope), {
      status: 'dead',
      attempts: 5,
      createdAt: T0,
    });
    await addDelivery(me.scope, id, await publish(me.scope), {
      status: 'delivered',
      attempts: 1,
      deliveredAt: T0,
      createdAt: new Date(T0.getTime() + MINUTE),
    });
    const newest = await addDelivery(me.scope, id, await publish(me.scope), {
      createdAt: new Date(T0.getTime() + 2 * MINUTE),
    });

    const page = await service.listDeliveries(id, { limit: 2, offset: 0 });
    expect(page.total).toBe(3);
    expect(page.items.map((i) => i.status)).toEqual(['pending', 'delivered']);
    expect(page.items[0]).toMatchObject({ id: newest, eventType: 'approval.decided' });
    const dead = await service.listDeliveries(id, { limit: 25, offset: 0, status: 'dead' });
    expect(dead.total).toBe(1);
    expect(dead.items).toHaveLength(1);

    me = await secondEntity(me);
    await expect(service.listDeliveries(id, { limit: 25, offset: 0 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('V9 replay makes a new row and is audited', async () => {
    const id = await addSub(me);
    const eventId = await publish(me.scope);
    const old = await addDelivery(me.scope, id, eventId, {
      status: 'delivered',
      attempts: 1,
      deliveredAt: T0,
    });

    const first = await service.replay(old, 'k1');
    expect(first).toMatchObject({ status: 'pending', replaySeq: 1, eventId });
    const { rows } = await ownerPool.query<{ meta: { replayOf: string } }>(
      `SELECT meta FROM audit.audit_events WHERE entity_id = $1 AND action = 'webhooks.delivery.replay'`,
      [first.id],
    );
    expect(rows.map((r) => r.meta.replayOf)).toEqual([old]);
    await expect(service.replay(old, 'k2')).resolves.toMatchObject({ replaySeq: 2 });

    const pending = await addDelivery(me.scope, id, await publish(me.scope));
    const error = await rejection(service.replay(pending, 'k3'));
    expect((error as HttpException).getStatus()).toBe(409);
    expect(codeOf(error)).toBe('webhook_delivery_not_final');
  });

  it('V10 another tenant sees and changes nothing', async () => {
    const a = me;
    const aId = await addSub(a);
    const aDelivery = await addDelivery(a.scope, aId, await publish(a.scope), {
      status: 'delivered',
      attempts: 1,
      deliveredAt: T0,
    });

    me = await newTenant();
    await expect(service.list()).resolves.toEqual([]);
    for (const attempt of [
      () => service.update(aId, { version: 1, name: 'x' }, 'k'),
      () => service.remove(aId, 'k'),
      () => service.sendTest(aId),
      () => service.listDeliveries(aId, { limit: 25, offset: 0 }),
      () => service.replay(aDelivery, 'k'),
    ]) {
      await expect(attempt()).rejects.toBeInstanceOf(NotFoundException);
    }
    expect(post).not.toHaveBeenCalled();
    expect((await subRowOf(aId))?.name).not.toBe('x');
  });
});
