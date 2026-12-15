import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UserDirectory } from '../../../platform/authz/user-directory';
import { CoreConfig } from '../../../platform/config/config';
import { DB } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { OUTBOX_QUEUE } from '../../../platform/notify/notify.constants';
import { GlPostWorkerModule } from '../engine/gl-post.worker.module';
import { GL_POST_QUEUE } from '../engine/gl-post.constants';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { GlStockValuationController } from './gl-stock-valuation.controller';
import { GlStockValuationService } from './gl-stock-valuation.service';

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

describe('stock valuation worker wiring', () => {
  it('M1 the worker has the supply gate and the stock source registry', async () => {
    BullModule.workerClass = NoopWorker;
    const moduleRef = await Test.createTestingModule({
      imports: [TestPlatformModule, GlPostWorkerModule],
    })
      .overrideProvider(getQueueToken(GL_POST_QUEUE))
      .useValue(noopQueue)
      .overrideProvider(getQueueToken(OUTBOX_QUEUE))
      .useValue(noopQueue)
      .compile();

    try {
      await moduleRef.init();
      expect(moduleRef.get(PostingGateRegistry).gateFor('supply')).toBeDefined();
      expect(moduleRef.get(GlStockValuationService)).toBeInstanceOf(GlStockValuationService);
      expect(() => moduleRef.get(GlStockValuationController)).toThrow();
    } finally {
      await moduleRef.close();
    }
  });
});
