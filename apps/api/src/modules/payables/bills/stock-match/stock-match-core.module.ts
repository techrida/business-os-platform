// The stock line read and the valuation source registration without HTTP (P7 unit S27). The worker loads it so
// Finance's bill loader sees stock lines there too (plan/units/F35.md section 16).
import { Module, type OnModuleInit } from '@nestjs/common';

import { GlStockValuationCoreModule } from '../../../gl/stock-valuation/gl-stock-valuation-core.module';
import { GlStockValuationService } from '../../../gl/stock-valuation/gl-stock-valuation.service';
import { StockMatchValuationSource } from './stock-match-valuation.source';

@Module({
  imports: [GlStockValuationCoreModule],
  providers: [StockMatchValuationSource],
  exports: [StockMatchValuationSource, GlStockValuationCoreModule],
})
export class StockMatchCoreModule implements OnModuleInit {
  constructor(
    private readonly valuation: GlStockValuationService,
    private readonly source: StockMatchValuationSource,
  ) {}

  onModuleInit(): void {
    this.valuation.registerSource(this.source);
  }
}
