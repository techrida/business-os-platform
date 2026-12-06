// Integration test of EventsService.publish on a real Postgres (unit X-S03): one row per event, written in the
// caller's transaction with the scope and actor withTx set, refused for an unregistered type, a payload of the
// wrong shape or a transaction withTx did not open, and hidden from another tenant by the policy.
// Real: migrations, bos_app queries, the service. Nothing is faked. Rows are read back on the owner pool; isolation
// is proven on the app pool only (the owner skips the policy).
// Run: pnpm --filter @bos/api exec vitest run src/platform/events/events.service.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createTenantWithEntity, domainEvents } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/db.module';
import { systemActor, withTx, type TxScope } from '../db/tx';
import { EventsService, UnknownDomainEventError } from './events.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scopeA: TxScope;
let scopeB: TxScope;
const events = new EventsService();
const actor = systemActor('events-test');

const validPayload = () => ({
  requestId: randomUUID(),
  documentType: 'test_memo',
  documentId: randomUUID(),
  outcome: 'approved',
});

async function rowsFor(entityId: string) {
  const result = await ownerPool.query<Record<string, unknown>>(
    'SELECT * FROM app.domain_events WHERE entity_id = $1',
    [entityId],
  );
  return result.rows;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  const a = await createTenantWithEntity(appPool);
  scopeA = { tenantId: a.tenantId, organizationId: a.organizationId };
  const b = await createTenantWithEntity(appPool);
  scopeB = { tenantId: b.tenantId, organizationId: b.organizationId };
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('EventsService.publish', () => {
  it("writes one row with the registry's version and entity type and the transaction's scope and actor", async () => {
    const entityId = randomUUID();
    const payload = validPayload();
    const { id } = await withTx(db, scopeA, actor, (tx) =>
      events.publish(tx, { type: 'approval.decided', entityId, payload }),
    );
    const rows = await rowsFor(entityId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id,
      type: 'approval.decided',
      type_version: 1,
      entity_type: 'approval_request',
      payload,
      tenant_id: scopeA.tenantId,
      organization_id: scopeA.organizationId,
      actor_kind: 'system',
      actor_id: 'system:events-test',
      correlation_id: actor.correlationId,
    });
    expect(rows[0]?.occurred_at).toBeInstanceOf(Date);
  });

  it('the event rolls back with its transaction', async () => {
    const entityId = randomUUID();
    await expect(
      withTx(db, scopeA, actor, async (tx) => {
        await events.publish(tx, { type: 'approval.decided', entityId, payload: validPayload() });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await rowsFor(entityId)).toEqual([]);
  });

  it('refuses a type that is not registered and writes nothing', async () => {
    const entityId = randomUUID();
    const refused = withTx(db, scopeA, actor, (tx) =>
      events.publish(tx, { type: 'nope.never', entityId, payload: {} }),
    );
    await expect(refused).rejects.toBeInstanceOf(UnknownDomainEventError);
    await expect(refused).rejects.toMatchObject({
      code: 'unknown_domain_event',
      message: 'Unknown domain event type: nope.never',
    });
    expect(await rowsFor(entityId)).toEqual([]);
  });

  it.each([
    ['an unknown outcome', { ...validPayload(), outcome: 'cancelled' }],
    ['an extra key', { ...validPayload(), extra: 1 }],
    ['an empty object', {}],
  ])(
    'refuses a payload that does not match the registered shape and writes nothing: %s',
    async (_case, payload) => {
      const entityId = randomUUID();
      await expect(
        withTx(db, scopeA, actor, (tx) =>
          events.publish(tx, { type: 'approval.decided', entityId, payload }),
        ),
      ).rejects.toMatchObject({ name: 'ZodError' });
      expect(await rowsFor(entityId)).toEqual([]);
    },
  );

  it('refuses a transaction that was not opened with withTx', async () => {
    const entityId = randomUUID();
    await expect(
      db.transaction((tx) =>
        events.publish(tx, { type: 'approval.decided', entityId, payload: validPayload() }),
      ),
    ).rejects.toThrow('needs a transaction opened with withTx');
    expect(await rowsFor(entityId)).toEqual([]);
  });

  it("tenant B cannot read tenant A's event through the app role", async () => {
    const entityId = randomUUID();
    await withTx(db, scopeA, actor, (tx) =>
      events.publish(tx, { type: 'approval.decided', entityId, payload: validPayload() }),
    );
    const seenByB = await withTx(db, scopeB, actor, (tx) => tx.select().from(domainEvents));
    expect(seenByB.filter((row) => row.tenantId === scopeA.tenantId)).toHaveLength(0);
    const seenByA = await withTx(db, scopeA, actor, (tx) => tx.select().from(domainEvents));
    expect(seenByA.map((row) => row.entityId)).toContain(entityId);
  });
});
