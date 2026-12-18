import type { ModuleMetadata } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { GlStockValuationCoreModule } from './gl-stock-valuation-core.module';
import { GlStockValuationService } from './gl-stock-valuation.service';
import type { StockValuationSource } from './stock-valuation.source';
import { SupplyPostingGate } from './supply-posting.gate';
import { compileStockValuationModule } from './test/harness';

const scope = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
};
const tx = {} as never;

async function buildModule(moduleToTest: NonNullable<ModuleMetadata['imports']>[number]) {
  const moduleRef = await compileStockValuationModule(moduleToTest);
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
