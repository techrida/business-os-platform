// Shared project documents and the two PM document owner types (P5-U4 stream D). Exports
// ProjectSharedDocumentsService for P5-U7's customer download. Registers `project_shared_document` and `pm_work_item`
// with DocumentsService; the registry throws on a duplicate owner type, so no other module may register either.
// PmCaller is listed here because a provider of PmModule is not visible inside the modules it imports.
import { Inject, Module, type OnModuleInit } from '@nestjs/common';

import { DB, type Db } from '../../../../platform/db/db.module';
import { DocumentsModule } from '../../../../platform/documents/documents.module';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { PmCaller } from '../../pm.caller';
import {
  drizzleProjectOwnerLoader,
  drizzleTeamLookup,
  drizzleWorkItemOwnerLoader,
  PmWorkItemOwnerPolicy,
  ProjectSharedDocumentOwnerPolicy,
} from './pm-document-owner.policies';
import { ProjectSharedDocumentsController } from './project-shared-documents.controller';
import { ProjectSharedDocumentsService } from './project-shared-documents.service';

@Module({
  imports: [DocumentsModule],
  controllers: [ProjectSharedDocumentsController],
  providers: [ProjectSharedDocumentsService, PmCaller],
  exports: [ProjectSharedDocumentsService],
})
export class PmSharedDocumentsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
  ) {}

  /** Once, when the module starts: the registry refuses a second registration of the same owner type. */
  onModuleInit(): void {
    this.documents.registerOwner(
      new ProjectSharedDocumentOwnerPolicy(
        drizzleProjectOwnerLoader(this.db),
        drizzleTeamLookup(this.db),
      ),
    );
    this.documents.registerOwner(new PmWorkItemOwnerPolicy(drizzleWorkItemOwnerLoader(this.db)));
  }
}
