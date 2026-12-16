import { randomUUID } from 'node:crypto';

import { createTenantWithEntity, outbox } from '@bos/db';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { type Db } from '../db/db.module';
import { type TxScope, systemActor, withTx } from '../db/tx';
import { cancelQueuedEmail } from './outbox-cancel';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

const T0 = new Date('2026-01-01T00:00:00Z');

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;

async function seed(
  scope: TxScope,
  dedupeKey: string,
  status: 'pending' | 'sending' | 'sent' | 'dead',
) {
  const id = randomUUID();
  await withTx(db, scope, systemActor('test'), async (tx) => {
    await tx.insert(outbox).values({
      id,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      kind: 'email',
      template: 'approval.pending',
      toEmail: `${id}@example.test`,
      subject: 'Subject',
      bodyText: 'Body',
      bodyHtml: '<p>Body</p>',
      dedupeKey,
      status,
      attempts: status === 'sending' ? 1 : 0,
      claimedAt: status === 'sending' ? T0 : null,
      sentAt: status === 'sent' ? T0 : null,
      nextAttemptAt: T0,
    });
  });
  return id;
}

async function rowOf(id: string) {
  const [row] = await db.select().from(outbox).where(eq(outbox.id, id));
  if (row === undefined) throw new Error(`no outbox row ${id}`);
  return row;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 10 });
  db = drizzle({ client: appPool });
  const tenantA = await createTenantWithEntity(appPool);
  const tenantB = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenantA.tenantId, organizationId: tenantA.organizationId };
  scopeB = { tenantId: tenantB.tenantId, organizationId: tenantB.organizationId };
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  await appPool.query('DELETE FROM app.outbox');
});

describe('cancelQueuedEmail', () => {
  it.each(['pending', 'sending'] as const)(
    'cancels a %s row; leaves sent, dead and another tenant alone',
    async (status) => {
      const candidateId = await seed(scopeA, 'k', status);
      const sentId = await seed(scopeA, 'k-sent', 'sent');
      const deadId = await seed(scopeA, 'k-dead', 'dead');
      const otherTenantId = await seed(scopeB, 'k', 'pending');

      await expect(
        withTx(db, scopeA, systemActor('test'), (tx) =>
          cancelQueuedEmail(tx, scopeA.tenantId, 'k'),
        ),
      ).resolves.toBe(1);

      const cancelled = await rowOf(candidateId);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.cancelledAt).not.toBeNull();
      expect(cancelled.claimedAt).toBeNull();
      expect((await rowOf(sentId)).status).toBe('sent');
      expect((await rowOf(deadId)).status).toBe('dead');
      expect((await rowOf(otherTenantId)).status).toBe('pending');

      await expect(
        withTx(db, scopeA, systemActor('test'), (tx) =>
          cancelQueuedEmail(tx, scopeA.tenantId, 'k'),
        ),
      ).resolves.toBe(0);
    },
  );
});
