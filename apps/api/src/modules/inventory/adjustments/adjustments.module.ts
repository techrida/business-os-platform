// Stock adjustments (P7 unit S32): requests, evidence files, the approval subject and its stock effect.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { ApprovalsModule } from '../../approvals/approvals.module';
import { ApprovalsService } from '../../approvals/requests.service';
import { StockModule } from '../stock/stock.module';
import {
  drizzleStockAdjustmentHeadLoader,
  StockAdjustmentOwnerPolicy,
} from './stock-adjustment-owner.policy';
import { StockAdjustmentSubject } from './stock-adjustment.subject';
import { StockAdjustmentsCaller } from './stock-adjustments.caller';
import { StockAdjustmentsController } from './stock-adjustments.controller';
import { StockAdjustmentsService } from './stock-adjustments.service';

@Module({
  imports: [
    AuditModule,
    ApprovalsModule,
    SettingsModule,
    DocumentsModule,
    NotifyModule,
    StockModule,
  ],
  controllers: [StockAdjustmentsController],
  providers: [StockAdjustmentsService, StockAdjustmentsCaller],
  exports: [StockAdjustmentsService],
})
export class AdjustmentsModule implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly documents: DocumentsService,
    private readonly adjustments: StockAdjustmentsService,
    @Inject(DB) private readonly db: Db,
  ) {}

  onModuleInit(): void {
    this.approvals.registerSubject(new StockAdjustmentSubject(this.adjustments));
    this.documents.registerOwner(
      new StockAdjustmentOwnerPolicy(drizzleStockAdjustmentHeadLoader(this.db)),
    );
  }
}
