// Customer returns (P7 unit S34): documents, receipt into quarantine, dispositions. S35 adds vendor returns in
// returns/vendor/ with its own module.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { StockAdjustmentsService } from '../adjustments/stock-adjustments.service';
import { AdjustmentsModule } from '../adjustments/adjustments.module';
import { StockModule } from '../stock/stock.module';
import { CustomerReturnsService } from './customer-returns.service';
import { StockReturnsCaller } from './stock-returns.caller';
import { StockReturnsController } from './stock-returns.controller';
import { StockReturnsReadService } from './stock-returns-read.service';

@Module({
  imports: [AuditModule, StockModule, AdjustmentsModule, SettingsModule],
  controllers: [StockReturnsController],
  providers: [CustomerReturnsService, StockReturnsReadService, StockReturnsCaller],
  exports: [CustomerReturnsService, StockReturnsReadService],
})
export class ReturnsModule implements OnModuleInit {
  constructor(
    private readonly adjustments: StockAdjustmentsService,
    private readonly returns: CustomerReturnsService,
  ) {}

  onModuleInit(): void {
    this.adjustments.registerDecidedHandler('return', (tx, scope, adjustment) =>
      this.returns.onScrapDecided(tx, scope, adjustment),
    );
  }
}
