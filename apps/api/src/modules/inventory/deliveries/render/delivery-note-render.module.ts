import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../../platform/audit/audit.module';
import { DB, type Db } from '../../../../platform/db/db.module';
import { DocumentsModule } from '../../../../platform/documents/documents.module';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { DeliveryOrdersCaller } from '../delivery-orders.caller';
import { DeliveryNoteDocumentController } from './delivery-note-document.controller';
import { DeliveryNoteDocumentService } from './delivery-note-document.service';
import { DeliveryNoteRenderNudgeModule } from './delivery-note-render.nudge';
import {
  drizzleDeliveryOrderHeadLoader,
  DeliveryOrderOwnerPolicy,
} from './delivery-order-owner.policy';

@Module({
  imports: [AuditModule, DocumentsModule, DeliveryNoteRenderNudgeModule],
  controllers: [DeliveryNoteDocumentController],
  providers: [DeliveryOrdersCaller, DeliveryNoteDocumentService],
})
export class DeliveryNoteRenderModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(
      new DeliveryOrderOwnerPolicy(drizzleDeliveryOrderHeadLoader(this.db)),
    );
  }
}
