// Integration test for WebhookFanout (unit X-S04): a real Postgres from Testcontainers (needs Docker). Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.fanout.integration.test.ts
//
// What must hold: one delivery per (event, active live webhook of the same tenant and entity, type named by it);
// nothing without a webhook (plan 5e: no webhook exists by default); only events since the webhook was created and
// inside the 7-day window (R-75); a second run, or two runs at once, add nothing twice.
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity, webhookSubscriptions } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CoreConfig, FieldKeyring } from '../config/config';
import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, type TxScope, withTx } from '../db/tx';
import { EventsService } from '../events/events.service';
import { WebhookFanout } from './webhooks.fanout';
import { WebhookSecretBox } from './webhooks.secret';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = '0123456789abcdef'.repeat(4);
const HOUR = 3_600_000;

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let box: WebhookSecretBox;
let events: EventsService;
let fanout: WebhookFanout;

interface Who {
  scope: TxScope;
  userId: string;
}
let A: Who;
let A2: Who;
let B: Who;

const PAYLOAD = {
  requestId: randomUUID(),
  documentType: 'test_memo',
  documentId: randomUUID(),
  outcome: 'approved',
};

async function newTenant(): Promise<Who> {
  const t = await createTenantWithEntity(appPool);
  const scope = { tenantId: t.tenantId, organizationId: t.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scope, idpOrgId: t.idpOrgId });
  return { scope, userId };
}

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
    events.publish(tx, { type: 'approval.decided', entityId: randomUUID(), payload: PAYLOAD }),
  );
  return id;
}

/** An event that happened `hoursAgo` hours ago (domain_events has no audit trigger, so the owner may insert it). */
async function oldEvent(scope: TxScope, hoursAgo: number): Promise<string> {
  const { rows } = await ownerPool.query<{ id: string }>(
    `INSERT INTO app.domain_events (tenant_id, organization_id, type, type_version, entity_type, entity_id, payload,
       actor_kind, actor_id, correlation_id, occurred_at)
     VALUES ($1, $2, 'approval.decided', 1, 'approval_request', gen_random_uuid(), $3, 'system',
       'system:webhooks-test', 'test-corr', now() - ($4::int * interval '1 hour'))
     RETURNING id`,
    [scope.tenantId, scope.organizationId, JSON.stringify(PAYLOAD), hoursAgo],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('insert returned no row');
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
      url: 'https://receiver.example/hooks',
      secretCiphertext: box.seal(id, SECRET),
      eventTypes: ['approval.decided'],
      createdBy: who.userId,
      ...overrides,
    });
  });
  return id;
}

async function deliveriesOf(subscriptionId: string) {
  const { rows } = await ownerPool.query<{
    event_id: string;
    replay_seq: number;
    status: string;
    attempts: number;
  }>(
    'SELECT event_id, replay_seq, status, attempts FROM app.webhook_deliveries WHERE subscription_id = $1',
    [subscriptionId],
  );
  return rows;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 10 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
  const ring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
  box = new WebhookSecretBox({ FIELD_ENC_KEYS: ring } as unknown as CoreConfig);
  events = new EventsService();
  fanout = new WebhookFanout(new TenantRunner(db), () => new Date());
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  await ownerPool.query('DELETE FROM app.webhook_deliveries');
  A = await newTenant();
  A2 = await secondEntity(A);
  B = await newTenant();
});

describe('WebhookFanout', () => {
  it('F1 with no webhook, an event makes no delivery', async () => {
    await publish(A.scope);
    await fanout.sweep(new Date());
    const { rows } = await ownerPool.query(
      'SELECT 1 FROM app.webhook_deliveries WHERE tenant_id = $1',
      [A.scope.tenantId],
    );
    expect(rows).toHaveLength(0);
  });

  it('F2 one delivery per matching webhook, made once', async () => {
    const sub = await addSub(A);
    const eventId = await publish(A.scope);
    await fanout.sweep(new Date());
    expect(await deliveriesOf(sub)).toEqual([
      { event_id: eventId, replay_seq: 0, status: 'pending', attempts: 0 },
    ]);
    await fanout.sweep(new Date());
    expect(await deliveriesOf(sub)).toHaveLength(1);
  });

  it('F3 paused, switched-off, deleted and other-type webhooks get nothing', async () => {
    const subs = [
      await addSub(A, { status: 'paused' }),
      await addSub(A, { status: 'disabled' }),
      await addSub(A, { deletedAt: new Date() }),
      // The database has no check on type names; the API would refuse this one.
      await addSub(A, { eventTypes: ['webhook.test'] }),
    ];
    await publish(A.scope);
    await fanout.sweep(new Date());
    for (const sub of subs) expect(await deliveriesOf(sub)).toEqual([]);
  });

  it('F4 an event of another entity or tenant is not sent to this webhook', async () => {
    const sub = await addSub(A);
    await publish(A2.scope);
    await publish(B.scope);
    await expect(fanout.sweep(new Date())).resolves.toMatchObject({ failedTenants: 0 });
    expect(await deliveriesOf(sub)).toEqual([]);
  });

  it('F5 old events are not sent to a new webhook, nor events older than the window', async () => {
    const fresh = await publish(A.scope);
    const created = await addSub(A, { createdAt: new Date(Date.now() + 1000) });
    // Created ten days ago, so only the 7-day window (R-75) keeps the old event out; the fresh one still goes.
    const older = await addSub(A, { createdAt: new Date(Date.now() - 240 * HOUR) });
    await oldEvent(A.scope, 7 * 24 + 1);
    await fanout.sweep(new Date());
    expect(await deliveriesOf(created)).toEqual([]);
    expect((await deliveriesOf(older)).map((d) => d.event_id)).toEqual([fresh]);
  });

  it('F5b an event inside the window still reaches an older webhook after a long outage', async () => {
    const sub = await addSub(A, { createdAt: new Date(Date.now() - 240 * HOUR) });
    // A weekend outage: the event is 3 days old when the worker comes back.
    const eventId = await oldEvent(A.scope, 72);
    await fanout.sweep(new Date());
    expect((await deliveriesOf(sub)).map((d) => d.event_id)).toEqual([eventId]);
  });

  it('F6 two webhooks get one delivery each; two sweeps at once add nothing twice', async () => {
    const first = await addSub(A);
    const second = await addSub(A);
    await publish(A.scope);
    const t = new Date();
    const runs = await Promise.all([fanout.sweep(t), fanout.sweep(t)]);
    for (const run of runs) expect(run.failedTenants).toBe(0);
    expect(await deliveriesOf(first)).toHaveLength(1);
    expect(await deliveriesOf(second)).toHaveLength(1);
  });
});
