// The outbox claim under row-level security (X-T06, 0312; X-T05 hand-off): a drain for one tenant claims only that
// tenant's rows, and a drain with no tenant claims nothing, because app.outbox's policy hides every row from bos_app
// when bos.tenant_id is unset. Work runs as bos_app through tenantScopedPool, the way the worker runs it
// (OutboxProcessor calls drainOnce(tenantId) inside forEachTenant); the owner pool only reads rows back.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/notify/outbox.rls.integration.test.ts
import { randomUUID } from 'node:crypto';

import { createTenantWithEntity, outbox } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { tenantScopedPool, type Db } from '../db/db.module';
import { runWithTenantScope } from '../db/tenant-scope';
import { type TxScope, systemActor, withTx } from '../db/tx';
import { type EmailProvider } from './email.provider';
import { OutboxDrainer } from './outbox.drainer';

const T0 = new Date('2026-01-01T00:00:00Z');

let testDb: TestDatabase;
let owner: Pool;
let appPool: Pool;
let db: Db;
let a: TxScope;
let b: TxScope;

const provider: EmailProvider = {
  send: () => Promise.resolve({ providerMessageId: '<rls@test>' }),
};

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

async function statusOf(id: string): Promise<string | undefined> {
  const { rows } = await owner.query<{ status: string }>(
    'SELECT status FROM app.outbox WHERE id = $1',
    [id],
  );
  return rows[0]?.status;
}

const drainer = () => new OutboxDrainer(db, provider, () => T0, { recordDeadLetter: vi.fn() });

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: tenantScopedPool(appPool) });
  const ta = await createTenantWithEntity(owner);
  const tb = await createTenantWithEntity(owner);
  a = { tenantId: ta.tenantId, organizationId: ta.organizationId };
  b = { tenantId: tb.tenantId, organizationId: tb.organizationId };
}, 120_000);

afterAll(async () => {
  await Promise.all([owner?.end(), appPool?.end()]);
  await testDb?.drop();
});

beforeEach(async () => {
  await owner.query('DELETE FROM app.outbox');
});

describe('outbox claim under row-level security', () => {
  it("O1 a drain for tenant A claims A's row and leaves B's", async () => {
    const rowA = await seed(a);
    const rowB = await seed(b);
    const result = await runWithTenantScope(
      a.tenantId,
      async () => await drainer().drainOnce(a.tenantId),
    );
    expect(result).toMatchObject({ claimed: 1 });
    expect(await statusOf(rowA)).not.toBe('pending');
    expect(await statusOf(rowB)).toBe('pending');
  });

  it('O2 a drain with no tenant claims nothing', async () => {
    const rowA = await seed(a);
    const rowB = await seed(b);
    expect(await drainer().drainOnce()).toMatchObject({ claimed: 0 });
    expect(await statusOf(rowA)).toBe('pending');
    expect(await statusOf(rowB)).toBe('pending');
  });
});
