import 'reflect-metadata';

// A module outside modules/ledger records a registered posting event through the real LedgerModule wiring, with no
// chart of accounts in the database (P7 unit F01, plan 5d "done when"). Needs Docker (Testcontainers).
// Run with: pnpm --filter @bos/api exec vitest run src/posting-contract.integration.test.ts
import { randomUUID } from 'node:crypto';

import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Test, type TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Db } from './platform/db/db.module';
import { systemActor, withTx } from './platform/db/tx';
import { GlLinkOwnerRegistry } from './modules/ledger/gl-link-owner.registry';
import { LedgerModule } from './modules/ledger/ledger.module';
import { LedgerService } from './modules/ledger/ledger.service';
import { PeriodGuard } from './modules/ledger/period-guard';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let moduleRef: TestingModule;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  db = drizzle({ client: appPool });
  moduleRef = await Test.createTestingModule({ imports: [LedgerModule] }).compile();
}, 180_000);

afterAll(async () => {
  await moduleRef?.close();
  await appPool?.end();
  await testDb?.drop();
});

describe('LedgerModule records posting events for other modules', () => {
  it('records a People event through LedgerModule with no chart of accounts', async () => {
    const ledger = moduleRef.get(LedgerService);
    const { tenantId, organizationId } = await createTenantWithEntity(appPool);
    const scope = { tenantId, organizationId };
    const actor = systemActor('posting-contract-test');
    const result = await withTx(db, scope, actor, (tx) =>
      ledger.recordPosting(tx, scope, actor, {
        eventType: 'people.expense_claim.approved',
        sourceType: 'expense_claim',
        sourceId: randomUUID(),
        accountingDate: '2026-11-09',
        documentDate: '2026-11-09',
        currency: 'NPR',
        fxRate: '1',
        components: [
          {
            key: 'expense',
            amount: '1500.00',
            amountNpr: '1500.00',
            link: { ownerType: 'expense_account', ownerId: randomUUID() },
          },
        ],
      }),
    );
    expect(result.created).toBe(true);
    expect(result.event.schemaVersion).toBe(2);
    // 0520 (F03) creates the chart table; this entity has no account in it.
    const { rows } = await withTx(
      db,
      scope,
      actor,
      async (tx) =>
        await tx.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM app.gl_accounts WHERE organization_id = ${organizationId}`,
        ),
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('exports the period guard and the link owner registry', () => {
    expect(moduleRef.get(PeriodGuard)).toBeInstanceOf(PeriodGuard);
    expect(moduleRef.get(GlLinkOwnerRegistry)).toBeInstanceOf(GlLinkOwnerRegistry);
    expect(moduleRef.get(GlLinkOwnerRegistry)).toBe(moduleRef.get(GlLinkOwnerRegistry));
  });
});
