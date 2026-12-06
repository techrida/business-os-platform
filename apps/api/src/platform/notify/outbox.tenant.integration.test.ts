// Integration test for the per-tenant outbox drain: drainOnce(tenantId) claims only that tenant's due rows, and
// drainOnce() with no tenant still claims every tenant's (the drainer tests rely on it). Real: postgres:16-alpine by
// Testcontainers (needs Docker), migrations, the bos_app role, withTx. Faked: the email provider and the clock.
// Run: pnpm --filter @bos/api exec vitest run src/platform/notify/outbox.tenant.integration.test.ts
import { randomUUID } from 'node:crypto';

import { createTenantWithEntity, outbox } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Db } from '../db/db.module';
import { type TxScope, systemActor, withTx } from '../db/tx';
import { type EmailProvider } from './email.provider';
import { OutboxDrainer } from './outbox.drainer';

const T0 = new Date('2026-01-01T00:00:00Z');

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;

async function seed(scope: TxScope): Promise<string> {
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
      dedupeKey: randomUUID(),
      status: 'pending',
      attempts: 0,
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

const accepting: EmailProvider = {
  send: () => Promise.resolve({ providerMessageId: randomUUID() }),
};

function drainer(): OutboxDrainer {
  return new OutboxDrainer(db, accepting, () => T0, { recordDeadLetter: vi.fn() });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 4 });
  db = drizzle({ client: appPool });
  const a = await createTenantWithEntity(appPool);
  const b = await createTenantWithEntity(appPool);
  scopeA = { tenantId: a.tenantId, organizationId: a.organizationId };
  scopeB = { tenantId: b.tenantId, organizationId: b.organizationId };
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  await appPool.query('DELETE FROM app.outbox');
});

describe('OutboxDrainer: one tenant at a time', () => {
  it("O1 drainOnce(tenantId) claims only that tenant's due rows", async () => {
    const rowA = await seed(scopeA);
    const rowB = await seed(scopeB);

    const result = await drainer().drainOnce(scopeA.tenantId);

    expect(result.claimed).toBe(1);
    expect((await rowOf(rowA)).status).toBe('sent');
    const b = await rowOf(rowB);
    expect(b.status).toBe('pending');
    expect(b.attempts).toBe(0);
  });

  it("O2 drainOnce() with no tenant still claims every tenant's rows", async () => {
    await seed(scopeA);
    await seed(scopeB);

    const result = await drainer().drainOnce();

    expect(result.claimed).toBe(2);
  });
});
