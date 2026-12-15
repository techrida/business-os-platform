// Integration tests for cancelled, reclaimed and late outbox claims. They use a real postgres:16-alpine
// started by Testcontainers (needs Docker); time is a fake clock, so the tests do not sleep.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/notify/outbox.cancel-lease.integration.test.ts
import { randomUUID } from 'node:crypto';

import { createTenantWithEntity, outbox } from '@bos/db';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Db } from '../db/db.module';
import { type TxScope, systemActor, withTx } from '../db/tx';
import { type EmailProvider } from './email.provider';
import { cancelQueuedEmail } from './outbox-cancel';
import { OutboxDrainer } from './outbox.drainer';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

const MINUTE = 60_000;
const T0 = new Date('2026-01-01T00:00:00Z');

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scope: TxScope;

type Seed = Partial<{
  dedupeKey: string;
  nextAttemptAt: Date;
  toEmail: string;
}>;

async function seed(s: Seed = {}): Promise<string> {
  const id = randomUUID();
  await withTx(db, scope, systemActor('test'), async (tx) => {
    await tx.insert(outbox).values({
      id,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      kind: 'email',
      template: 'approval.pending',
      toEmail: s.toEmail ?? `${id}@example.test`,
      subject: 'Subject',
      bodyText: 'Body',
      bodyHtml: '<p>Body</p>',
      dedupeKey: s.dedupeKey ?? randomUUID(),
      status: 'pending',
      attempts: 0,
      nextAttemptAt: s.nextAttemptAt ?? T0,
    });
  });
  return id;
}

async function rowOf(id: string) {
  const [row] = await db.select().from(outbox).where(eq(outbox.id, id));
  if (row === undefined) throw new Error(`no outbox row ${id}`);
  return row;
}

const warnLog = vi.fn();

beforeAll(async () => {
  testDb = await createTestDatabase();

  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin.end();

  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await bosAdmin.end();

  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 10 });
  db = drizzle({ client: appPool });

  const { tenantId, organizationId } = await createTenantWithEntity(appPool);
  scope = { tenantId, organizationId };
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  await appPool.query('DELETE FROM app.outbox');
  warnLog.mockClear();
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(warnLog);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const metrics = () => ({ recordDeadLetter: vi.fn() });

describe('OutboxDrainer: cancellation, claim ownership and send lease', () => {
  it('does not send a row cancelled after its claim', async () => {
    const r1Key = randomUUID();
    const r2Key = randomUUID();
    const r1Id = await seed({
      dedupeKey: r1Key,
      nextAttemptAt: new Date(T0.getTime() - MINUTE),
      toEmail: 'r1@example.test',
    });
    const r2Id = await seed({ dedupeKey: r2Key, toEmail: 'r2@example.test' });
    const sentTo: string[] = [];
    const provider: EmailProvider = {
      async send(message) {
        sentTo.push(message.to);
        if (sentTo.length === 1) {
          const cancelledKey = message.to === 'r1@example.test' ? r2Key : r1Key;
          await withTx(db, scope, systemActor('test'), (tx) =>
            cancelQueuedEmail(tx, scope.tenantId, cancelledKey),
          );
        }
        return { providerMessageId: `<${message.to}>` };
      },
    };
    const drainer = new OutboxDrainer(db, provider, () => T0, metrics());

    const result = await drainer.drainOnce();

    expect(sentTo).toHaveLength(1);
    const cancelledId = sentTo[0] === 'r1@example.test' ? r2Id : r1Id;
    expect((await rowOf(cancelledId)).status).toBe('cancelled');
    expect(result.sent).toBe(1);
  });

  it('does not send a row another worker reclaimed before its turn', async () => {
    const r1Id = await seed({
      nextAttemptAt: new Date(T0.getTime() - MINUTE),
      toEmail: 'r1@example.test',
    });
    const r2Id = await seed({ toEmail: 'r2@example.test' });
    const sentTo: string[] = [];
    const provider: EmailProvider = {
      async send(message) {
        sentTo.push(message.to);
        if (sentTo.length === 1) {
          const reclaimedId = message.to === 'r1@example.test' ? r2Id : r1Id;
          await appPool.query(
            "UPDATE app.outbox SET status = 'pending', claimed_at = NULL WHERE id = $1",
            [reclaimedId],
          );
        }
        return { providerMessageId: `<${message.to}>` };
      },
    };
    const drainer = new OutboxDrainer(db, provider, () => T0, metrics());

    await drainer.drainOnce();

    expect(sentTo).toHaveLength(1);
    const reclaimedId = sentTo[0] === 'r1@example.test' ? r2Id : r1Id;
    const sentId = sentTo[0] === 'r1@example.test' ? r1Id : r2Id;
    expect((await rowOf(reclaimedId)).status).toBe('pending');
    expect((await rowOf(sentId)).status).toBe('sent');
  });

  it('stores the Message-ID at claim and sends with it; the same id on a retry, a new one after a resend', async () => {
    const id = await seed();
    let now = T0;
    const sentMessageIds: (string | undefined)[] = [];
    let sends = 0;
    const provider: EmailProvider = {
      send(message) {
        sentMessageIds.push(message.messageId);
        sends += 1;
        if (sends === 1) return Promise.reject(new Error('temporary SMTP failure'));
        return Promise.resolve({ providerMessageId: `<msg-${sends}@provider.test>` });
      },
    };
    const drainer = new OutboxDrainer(
      db,
      provider,
      () => now,
      metrics(),
      undefined,
      'example.test',
    );

    await drainer.drainOnce();
    now = new Date(T0.getTime() + MINUTE);
    await drainer.drainOnce();

    const firstMessageId = `${id}.0@example.test`;
    expect(sentMessageIds).toEqual([firstMessageId, firstMessageId]);
    expect((await rowOf(id)).messageId).toBe(firstMessageId);

    await appPool.query(
      "UPDATE app.outbox SET resend_count = 1, status = 'pending', attempts = 0 WHERE id = $1",
      [id],
    );
    await drainer.drainOnce();

    const resentMessageId = `${id}.1@example.test`;
    expect(sentMessageIds[2]).toBe(resentMessageId);
    expect((await rowOf(id)).messageId).toBe(resentMessageId);
  });

  it('skips a row whose claim is 9 minutes old when its turn comes', async () => {
    const r1Id = await seed({
      nextAttemptAt: new Date(T0.getTime() - MINUTE),
      toEmail: 'r1@example.test',
    });
    const r2Id = await seed({ toEmail: 'r2@example.test' });
    let now = T0;
    const sentTo: string[] = [];
    const provider: EmailProvider = {
      send(message) {
        sentTo.push(message.to);
        if (sentTo.length === 1) now = new Date(T0.getTime() + 9 * MINUTE);
        return Promise.resolve({ providerMessageId: `<${message.to}>` });
      },
    };
    const drainer = new OutboxDrainer(db, provider, () => now, metrics());

    await drainer.drainOnce();

    expect(sentTo).toHaveLength(1);
    const skippedId = sentTo[0] === 'r1@example.test' ? r2Id : r1Id;
    expect((await rowOf(skippedId)).status).toBe('sending');
    expect(warnLog.mock.calls.some(([message]) => String(message).includes('9 minutes old'))).toBe(
      true,
    );

    now = new Date(T0.getTime() + 11 * MINUTE);
    await drainer.drainOnce();

    expect(sentTo).toHaveLength(2);
    expect((await rowOf(skippedId)).status).toBe('sent');
    const firstSentId = sentTo[0] === 'r1@example.test' ? r1Id : r2Id;
    expect((await rowOf(firstSentId)).status).toBe('sent');
  });
});
