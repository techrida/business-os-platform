// Comments on business records (US-113, unit C01). The record modules (leads, opportunities, customers, quotations,
// sales orders, invoices, payments, projects) import this module and register their CommentSubject on init; this
// module imports none of them, so there is no cycle. It registers the `record_comment` documents owner.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { NotifyModule } from '../../platform/notify/notify.module';
import { CommentDocumentPolicy } from './comment-document.policy';
import { CommentsCaller } from './comments.caller';
import { CommentsController } from './comments.controller';
import { CommentsService } from './comments.service';

@Module({
  imports: [AuditModule, NotifyModule, DocumentsModule],
  controllers: [CommentsController],
  providers: [CommentsService, CommentsCaller],
  exports: [CommentsService],
})
export class CommentsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly comments: CommentsService,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(new CommentDocumentPolicy(this.db, this.comments));
  }
}
