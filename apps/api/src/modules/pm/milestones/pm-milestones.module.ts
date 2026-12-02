// Milestones, deliverables and the customer sign-off seam (P5-U4 stream D), plus two sub-modules: shared documents
// with the PM document owner policies, and the staff side of the portal comments. Exports PmMilestonesService and,
// through the re-exported sub-module, ProjectSharedDocumentsService, both for P5-U7's portal. The billing port
// forwards sign-off in the caller's transaction to SalesOrdersService.
import { Module } from '@nestjs/common';

import { SalesOrdersModule } from '../../sales-orders/sales-orders.module';
import { SalesOrdersService } from '../../sales-orders/sales-orders.service';
import { DELIVERY_BILLING_PORT, type DeliveryBillingPort } from './delivery-billing.port';
import { PmCaller } from '../pm.caller';
import { PmMilestonesController } from './pm-milestones.controller';
import { PmMilestonesService } from './pm-milestones.service';
import { PmPortalCommentsModule } from './portal-comments/pm-portal-comments.module';
import { PmSharedDocumentsModule } from './shared-documents/pm-shared-documents.module';

@Module({
  imports: [PmSharedDocumentsModule, PmPortalCommentsModule, SalesOrdersModule],
  controllers: [PmMilestonesController],
  providers: [
    PmMilestonesService,
    PmCaller,
    {
      provide: DELIVERY_BILLING_PORT,
      inject: [SalesOrdersService],
      useFactory: (orders: SalesOrdersService): DeliveryBillingPort => ({
        async markBillableFromDelivery(tx, input, actorUserId, scope) {
          await orders.markBillableFromDelivery(
            tx,
            scope,
            { kind: 'user', id: actorUserId },
            input,
          );
        },
      }),
    },
  ],
  exports: [PmMilestonesService, PmSharedDocumentsModule, PmPortalCommentsModule],
})
export class PmMilestonesModule {}
