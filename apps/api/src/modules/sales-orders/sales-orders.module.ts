// Sales orders module (P3 unit U9): confirm an accepted quotation version as a sales order, list and read orders,
// and mark a schedule line billable. Imports SettingsModule (SettingsService, NumberingService), AuditModule and
// LedgerModule (lock helper and open amounts for `deliveryReleased`) and NotifyModule (Finance's bell notice when a
// delivery sign-off makes a line billable, P5); the database is global. Exports the service
// so P4's delivery module and the invoicing units can call it. Only AppModule imports this module.
// Exports DeliveryGate for Supply's dispatch (P7 C27).
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { CommentsModule } from '../comments/comments.module';
import { CommentsService } from '../comments/comments.service';
import { SearchModule } from '../search/search.module';
import { SearchService } from '../search/search.service';
import { LedgerModule } from '../ledger/ledger.module';
import { DeliveryGate } from './delivery-gate';
import { SalesOrdersCaller } from './sales-orders.caller';
import { SalesOrdersController } from './sales-orders.controller';
import { SalesOrdersService } from './sales-orders.service';
import { SalesOrderCommentSubject } from './sales-order.comment-subject';
import { SALES_ORDER_SEARCH } from './sales-order.search-provider';

@Module({
  imports: [SearchModule, AuditModule, LedgerModule, NotifyModule, SettingsModule, CommentsModule],
  controllers: [SalesOrdersController],
  providers: [SalesOrdersService, SalesOrdersCaller, DeliveryGate],
  exports: [SalesOrdersService, DeliveryGate],
})
export class SalesOrdersModule implements OnModuleInit {
  constructor(
    private readonly comments: CommentsService,
    private readonly search: SearchService,
  ) {}

  onModuleInit(): void {
    this.comments.registerSubject(new SalesOrderCommentSubject());
    this.search.registerProvider(SALES_ORDER_SEARCH);
  }
}
