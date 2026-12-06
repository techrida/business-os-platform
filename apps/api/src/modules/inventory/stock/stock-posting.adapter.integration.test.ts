import 'reflect-metadata';

// The ten Supply posting events go through the real stock posting adapter into Finance's ledger (P7 unit S22, AC-10).
// Needs Docker (Testcontainers).
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/stock/stock-posting.adapter.integration.test.ts
import { randomUUID } from 'node:crypto';

import { type PostingEventV2, PostingEventV2Schema, SUPPLY_POSTING_EVENTS } from '@bos/contracts';
import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Test, type TestingModule } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Db } from '../../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { LedgerModule } from '../../ledger/ledger.module';
import { LedgerService } from '../../ledger/ledger.service';
import { kathmanduDay } from '../../quotations/reference/reference.types';
import { LedgerStockPostingAdapter } from './stock-posting.adapter';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let moduleRef: TestingModule;
let adapter: LedgerStockPostingAdapter;
let scope: TxScope;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  db = drizzle({ client: appPool });
  moduleRef = await Test.createTestingModule({ imports: [LedgerModule] }).compile();
  adapter = new LedgerStockPostingAdapter(moduleRef.get(LedgerService));
  const { tenantId, organizationId } = await createTenantWithEntity(appPool);
  scope = { tenantId, organizationId };
}, 180_000);

afterAll(async () => {
  await moduleRef?.close();
  await appPool?.end();
  await testDb?.drop();
});

type SupplyEvent = (typeof SUPPLY_POSTING_EVENTS)[number];

function eventOf(type: SupplyEvent, sourceId: string, reverses?: SupplyEvent): PostingEventV2 {
  const day = kathmanduDay(new Date());
  return PostingEventV2Schema.parse({
    eventType: type.eventType,
    sourceType: type.sourceTypes[0],
    sourceId,
    accountingDate: day,
    documentDate: day,
    currency: 'NPR',
    fxRate: '1',
    components: type.components.map((c) => ({
      key: c.key,
      amount: '100.00',
      amountNpr: '100.00',
      link: { ownerType: 'catalog_category', ownerId: randomUUID() },
    })),
    ...(reverses
      ? {
          reverses: {
            sourceType: reverses.sourceTypes[0],
            sourceId,
            eventType: reverses.eventType,
          },
        }
      : {}),
  });
}

describe('LedgerStockPostingAdapter', () => {
  it('records each of the ten Supply events with positive amounts', async () => {
    const actor = systemActor('stock-posting-test');
    const post = (event: PostingEventV2) =>
      withTx(db, scope, actor, (tx) => adapter.post(tx, scope, actor, event));
    for (const type of SUPPLY_POSTING_EVENTS) {
      const sourceId = randomUUID();
      const forward = SUPPLY_POSTING_EVENTS.find(
        (e) => 'reversedBy' in e && e.reversedBy === type.eventType,
      );
      if (forward) await post(eventOf(forward, sourceId));
      const event = eventOf(type, sourceId, forward);
      await expect(post(event), type.eventType).resolves.toEqual({
        created: true,
        accountingDate: event.accountingDate,
      });
      await expect(post(event), type.eventType).resolves.toMatchObject({ created: false });
    }
  });
});
