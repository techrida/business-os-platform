// Finance module of modules/gl/stock-valuation (P7). Created empty by F00 and listed in AppModule; F35 fills it.
import { Module } from '@nestjs/common';

import { GlStockValuationCaller } from './gl-stock-valuation.caller';
import { GlStockValuationController } from './gl-stock-valuation.controller';
import { GlStockValuationCoreModule } from './gl-stock-valuation-core.module';

@Module({
  imports: [GlStockValuationCoreModule],
  controllers: [GlStockValuationController],
  providers: [GlStockValuationCaller],
  exports: [GlStockValuationCoreModule],
})
export class GlStockValuationModule {}
