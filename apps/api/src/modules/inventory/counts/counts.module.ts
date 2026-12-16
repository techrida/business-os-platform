// Stock counts (P7 unit S33): counts, count sheets, and closing a count when its adjustment is decided.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { StockAdjustmentsService } from '../adjustments/stock-adjustments.service';
import { AdjustmentsModule } from '../adjustments/adjustments.module';
import {
  drizzleStockCountHeadLoader,
  StockCountOwnerPolicy,
} from './stock-count-owner.policy';
import { StockCountsCaller } from './stock-counts.caller';
import { StockCountsController } from './stock-counts.controller';
import { StockCountsService } from './stock-counts.service';

@Module({
  imports: [AuditModule, SettingsModule, DocumentsModule, AdjustmentsModule],
  controllers: [StockCountsController],
  providers: [StockCountsService, StockCountsCaller],
})
export class CountsModule implements OnModuleInit {
  constructor(
    private readonly documents: DocumentsService,
    private readonly adjustments: StockAdjustmentsService,
    private readonly counts: StockCountsService,
    @Inject(DB) private readonly db: Db,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(
      new StockCountOwnerPolicy(drizzleStockCountHeadLoader(this.db)),
    );
    this.adjustments.registerDecidedHandler('count', (tx, scope, adjustment) =>
      this.counts.onAdjustmentDecided(tx, scope, adjustment),
    );
  }
}
