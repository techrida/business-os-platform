import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Global, Module, type ModuleMetadata } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CoreConfig } from '../../../platform/config/config';
import { DB } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { UserDirectory } from '../../../platform/authz/user-directory';
import { OUTBOX_QUEUE } from '../../../platform/notify/notify.constants';
import { GL_POST_QUEUE } from '../engine/gl-post.constants';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { GlStockValuationCoreModule } from './gl-stock-valuation-core.module';
import { GlStockValuationService } from './gl-stock-valuation.service';
import type { StockValuationSource } from './stock-valuation.source';
import { SupplyPostingGate } from './supply-posting.gate';

const scope = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
};
const tx = {} as never;
const noopQueue = {
  add: vi.fn().mockResolvedValue(undefined),
  close: vi.fn().mockResolvedValue(undefined),
  upsertJobScheduler: vi.fn().mockResolvedValue(undefined),
};

@Global()
@Module({
  imports: [
    BullModule.forRoot({
      connection: { host: '127.0.0.1', port: 1, lazyConnect: true, enableOfflineQueue: false },
    }),
  ],
  providers: [
    { provide: DB, useValue: {} },
    { provide: CoreConfig, useValue: {} },
    { provide: UserDirectory, useValue: {} },
    TenantRunner,
  ],
  exports: [DB, CoreConfig, UserDirectory, TenantRunner, BullModule],
})
class TestPlatformModule {}

async function buildModule(moduleToTest: NonNullable<ModuleMetadata['imports']>[number]) {
  const moduleRef = await Test.createTestingModule({
    imports: [TestPlatformModule, moduleToTest],
  })
    .overrideProvider(getQueueToken(GL_POST_QUEUE))
    .useValue(noopQueue)
    .overrideProvider(getQueueToken(OUTBOX_QUEUE))
    .useValue(noopQueue)
    .compile();
  await moduleRef.init();
  return moduleRef;
}

afterEach(() => vi.restoreAllMocks());

describe('Supply posting gate', () => {
  it('G1 the gate answers the start date', async () => {
    const stockValuation = {
      postsFrom: vi.fn().mockResolvedValue('2026-11-01'),
    } as unknown as GlStockValuationService;
    const gate = new SupplyPostingGate(stockValuation);

    expect(gate.owner).toBe('supply');
    await expect(gate.postsFrom(tx, scope)).resolves.toBe('2026-11-01');
    expect(stockValuation.postsFrom).toHaveBeenCalledWith(tx, scope);
  });

  it('G2 the core module registers the gate once and refuses a second source', async () => {
    const moduleRef = await buildModule(GlStockValuationCoreModule);
    try {
      const gate = moduleRef.get(SupplyPostingGate);
      expect(moduleRef.get(PostingGateRegistry).gateFor('supply')).toBe(gate);

      const service = moduleRef.get(GlStockValuationService);
      const source: StockValuationSource = {
        activate: vi
          .fn()
          .mockResolvedValue({ adjustmentId: '00000000-0000-4000-8000-000000000003' }),
        stockBillLineIds: vi.fn().mockResolvedValue([]),
      };
      service.registerSource(source);
      expect(() => service.registerSource(source)).toThrow(
        'a stock valuation source is already registered',
      );
    } finally {
      await moduleRef.close();
    }
  });
});
