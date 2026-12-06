// Integration test for the WebhookDrainer claim guard (unit X-S04), copying outbox.claim.integration.test.ts: a real
// Postgres from Testcontainers (needs Docker) and a receiver the test settles by hand. Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.claim.integration.test.ts
//
// The race it pins down: drainer A claims a row and its send hangs, the claim goes stale, drainer B reclaims it. A's
// late result must change nothing: a delivered row stays delivered, a dead row is announced once, and two drainers at
// once never send one row twice.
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
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import { type CoreConfig, FieldKeyring } from '../config/config';
import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { systemActor, type TxScope, UNAUDITED_WRITE, withTx } from '../db/tx';
import { EventsService } from '../events/events.service';
import type { PinnedAnswer } from '../net/pinned-https';
import { WebhookDrainer } from './webhooks.drainer';
import type { WebhookGuard, WebhookPost } from './webhooks.outbound';
import { WebhookSecretBox } from './webhooks.secret';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = '0123456789abcdef'.repeat(4);
const T0 = new Date('2026-01-01T00:00:00Z');
const MINUTE = 60_000;
/** WEBHOOK_STALE_CLAIM_MIN + 1. */
const T_B = new Date(T0.getTime() + 11 * MINUTE);

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let tenants: TenantRunner;
let audit: AuditService;
let box: WebhookSecretBox;
let events: EventsService;
let scope: TxScope;
let userId: string;
let subId: string;

const guard: WebhookGuard = () =>
  Promise.resolve({ hostname: 'receiver.example', address: '93.184.216.34' });
const answer204: WebhookPost = () => Promise.resolve({ status: 204, bodyText: '' });
const warnLog = vi.fn();

function fakes() {
  return {
    notify: { notifyRole: vi.fn().mockResolvedValue(undefined) },
    alerts: { raise: vi.fn().mockResolvedValue({ sent: true }) },
  };
}

function drainer(at: Date, post: WebhookPost, f = fakes()): WebhookDrainer {
  return new WebhookDrainer(
    tenants,
    { guard, post },
    box,
    () => at,
    audit,
    { setRows: vi.fn() },
    f.notify,
    f.alerts,
  );
}

/** A receiver whose answer waits until the test settles it, so the test decides when "late" is. */
function hangingPost() {
  let entered: () => void = () => undefined;
  const postStarted = new Promise<void>((resolve) => (entered = resolve));
  let settle: (a: PinnedAnswer) => void = () => undefined;
  const post: WebhookPost = () =>
    new Promise((resolve) => {
      settle = resolve;
      entered();
    });
  return { post, postStarted, settle: (a: PinnedAnswer) => settle(a) };
}

async function seed(overrides: Partial<typeof webhookDeliveries.$inferInsert> = {}) {
  const { id: eventId } = await withTx(db, scope, systemActor('webhooks-test'), (tx) =>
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
        subscriptionId: subId,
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
    last_error: string | null;
  }>('SELECT status, attempts, last_error FROM app.webhook_deliveries WHERE id = $1', [id]);
  const row = rows[0];
  if (row === undefined) throw new Error(`no delivery ${id}`);
  return row;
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
  const t = await createTenantWithEntity(appPool);
  scope = { tenantId: t.tenantId, organizationId: t.organizationId };
  ({ userId } = await createStaffUser(appPool, { ...scope, idpOrgId: t.idpOrgId }));
  subId = randomUUID();
  await withTx(db, scope, systemActor('webhooks-test'), async (tx) => {
    await tx.insert(webhookSubscriptions).values({
      id: subId,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      name: 'claim-hook',
      url: 'https://receiver.example/hooks',
      secretCiphertext: box.seal(subId, SECRET),
      eventTypes: ['approval.decided'],
      createdBy: userId,
    });
  });
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  await ownerPool.query('DELETE FROM app.webhook_deliveries');
  warnLog.mockClear();
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(warnLog);
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WebhookDrainer: claim guard', () => {
  it('Q1 a late failure of a lost claim does not move a delivered row back to retry', async () => {
    const id = await seed();
    const a = hangingPost();
    const passA = drainer(T0, a.post).drainOnce();
    await a.postStarted;

    await expect(drainer(T_B, answer204).drainOnce()).resolves.toMatchObject({
      claimed: 1,
      delivered: 1,
    });

    a.settle({ status: 500, bodyText: '' });
    await passA;
    expect((await rowOf(id)).status).toBe('delivered');
    expect(
      warnLog.mock.calls.some((c) => String(c[0]).includes('was claimed by another worker')),
    ).toBe(true);
  });

  it('Q2 a lost last attempt is announced dead once', async () => {
    const id = await seed({ attempts: 4 });
    const a = hangingPost();
    const fa = fakes();
    const passA = drainer(T0, a.post, fa).drainOnce();
    await a.postStarted;

    const fb = fakes();
    await expect(drainer(T_B, answer204, fb).drainOnce()).resolves.toMatchObject({
      claimed: 0,
      dead: 1,
    });

    a.settle({ status: 500, bodyText: '' });
    await passA;
    expect(await rowOf(id)).toMatchObject({
      status: 'dead',
      last_error: 'The sender stopped while sending, no attempts left.',
    });
    expect(fb.notify.notifyRole).toHaveBeenCalledTimes(1);
    expect(fa.notify.notifyRole).not.toHaveBeenCalled();
    expect(fb.alerts.raise).toHaveBeenCalledTimes(1);
    expect(fa.alerts.raise).not.toHaveBeenCalled();
  });

  it('Q3 two drainers at once send each row once', async () => {
    const ids = new Set<string>();
    for (let i = 0; i < 30; i += 1) ids.add(await seed());
    const seen: string[] = [];
    const recordingPost: WebhookPost = (_target, _url, _body, _timeout, headers) => {
      seen.push(headers['X-BOS-Delivery'] ?? '');
      return Promise.resolve({ status: 204, bodyText: '' });
    };
    const a = drainer(T0, recordingPost);
    const b = drainer(T0, recordingPost);
    await Promise.all([a.drainOnce(), b.drainOnce()]);
    await a.drainOnce();

    expect(seen).toHaveLength(30);
    expect(new Set(seen)).toEqual(ids);
    const { rows } = await ownerPool.query<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM app.webhook_deliveries',
    );
    expect(rows).toHaveLength(30);
    for (const row of rows) expect(row).toEqual({ status: 'delivered', attempts: 1 });
  });
});
