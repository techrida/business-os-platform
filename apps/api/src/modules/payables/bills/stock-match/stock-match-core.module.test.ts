import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UserDirectory } from '../../../../platform/authz/user-directory';
import { CoreConfig } from '../../../../platform/config/config';
import { DB } from '../../../../platform/db/db.module';
import { TenantRunner } from '../../../../platform/db/tenant-run';
import { OUTBOX_QUEUE } from '../../../../platform/notify/notify.constants';
import { GL_POST_QUEUE } from '../../../gl/engine/gl-post.constants';
import { GlPostWorkerModule } from '../../../gl/engine/gl-post.worker.module';
import { GlStockValuationService } from '../../../gl/stock-valuation/gl-stock-valuation.service';
import { WorkerModule } from '../../../../worker.module';
import { StockMatchCoreModule } from './stock-match-core.module';
import { StockMatchValuationSource } from './stock-match-valuation.source';
import { StockMatchService } from './stock-match.service';

const noopQueue = {
  add: vi.fn().mockResolvedValue(undefined),
  close: vi.fn().mockResolvedValue(undefined),
  upsertJobScheduler: vi.fn().mockResolvedValue(undefined),
};

class NoopWorker {
  on(): this {
    return this;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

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

afterEach(() => vi.restoreAllMocks());

describe('stock match worker wiring', () => {
  it('M1 the worker loads the stock source and stock lines are read there', async () => {
    BullModule.workerClass = NoopWorker;
    const moduleRef = await Test.createTestingModule({
      imports: [TestPlatformModule, GlPostWorkerModule, StockMatchCoreModule],
    })
      .overrideProvider(getQueueToken(GL_POST_QUEUE))
      .useValue(noopQueue)
      .overrideProvider(getQueueToken(OUTBOX_QUEUE))
      .useValue(noopQueue)
      .compile();

    try {
      await moduleRef.init();
      expect(moduleRef.get(GlStockValuationService).hasSource()).toBe(true);
      await expect(
        moduleRef
          .get(StockMatchValuationSource)
          .activate({} as never, {} as never, {} as never, '2026-11-01'),
      ).rejects.toThrow('stock valuation start runs in the API process only');
      expect(Reflect.getMetadata('imports', WorkerModule)).toContain(StockMatchCoreModule);
      expect(() => moduleRef.get(StockMatchService)).toThrow();
    } finally {
      await moduleRef.close();
    }
  });
});
