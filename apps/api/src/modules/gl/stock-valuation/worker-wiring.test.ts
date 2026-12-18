import { BullModule } from '@nestjs/bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GlPostWorkerModule } from '../engine/gl-post.worker.module';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { GlStockValuationController } from './gl-stock-valuation.controller';
import { GlStockValuationService } from './gl-stock-valuation.service';
import { compileStockValuationModule } from './test/harness';

class NoopWorker {
  on(): this {
    return this;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

afterEach(() => vi.restoreAllMocks());

describe('stock valuation worker wiring', () => {
  it('M1 the worker has the supply gate and the stock source registry', async () => {
    const previousWorkerClass = BullModule.workerClass;
    BullModule.workerClass = NoopWorker;
    const moduleRef = await compileStockValuationModule(GlPostWorkerModule);

    try {
      await moduleRef.init();
      expect(moduleRef.get(PostingGateRegistry).gateFor('supply')).toBeDefined();
      expect(moduleRef.get(GlStockValuationService)).toBeInstanceOf(GlStockValuationService);
      expect(() => moduleRef.get(GlStockValuationController)).toThrow();
    } finally {
      await moduleRef.close();
      BullModule.workerClass = previousWorkerClass;
    }
  });
});
