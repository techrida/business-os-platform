// Bills against stock receipts (P7 unit S27): matching at approval and void, the activation entry, Finance's close read.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { AdjustmentsModule } from '../../../inventory/adjustments/adjustments.module';
import { StockModule } from '../../../inventory/stock/stock.module';
import { StockCloseReadService } from './stock-close-read.service';
import { StockMatchCoreModule } from './stock-match-core.module';
import { StockMatchValuationSource } from './stock-match-valuation.source';
import { StockMatchService } from './stock-match.service';

@Module({
  imports: [StockMatchCoreModule, AdjustmentsModule, StockModule, AuditModule],
  providers: [StockMatchService, StockCloseReadService],
  exports: [StockMatchService, StockCloseReadService],
})
export class StockMatchModule implements OnModuleInit {
  constructor(
    private readonly source: StockMatchValuationSource,
    private readonly stockMatch: StockMatchService,
  ) {}

  onModuleInit(): void {
    this.source.bindActivation(this.stockMatch);
  }
}
