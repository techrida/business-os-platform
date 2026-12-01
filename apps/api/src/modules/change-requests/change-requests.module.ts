import { Module, Inject, type OnModuleInit } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { SettingsModule } from '../../platform/settings/settings.module';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { drizzleTeamLookup } from '../pm/milestones/shared-documents/pm-document-owner.policies';
import { ProjectsCaller } from '../projects/projects.caller';
import { ProjectsModule } from '../projects/projects.module';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { ChangeRequestDocumentOwnerPolicy, crOwnerLoader } from './change-request-document.policy';
import { ChangeRequestApprovalSubject } from './change-request.subject';
import { ChangeRequestsController } from './change-requests.controller';
import { ChangeRequestsService } from './change-requests.service';

@Module({
  imports: [
    AuditModule,
    SettingsModule,
    NotifyModule,
    DocumentsModule,
    ApprovalsModule,
    ProjectsModule,
    SalesOrdersModule,
  ],
  controllers: [ChangeRequestsController],
  providers: [ProjectsCaller, ChangeRequestsService],
  exports: [ChangeRequestsService],
})
export class ChangeRequestsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}
  onModuleInit() {
    this.documents.registerOwner(
      new ChangeRequestDocumentOwnerPolicy(crOwnerLoader(this.db), drizzleTeamLookup(this.db)),
    );
    this.approvals.registerSubject(new ChangeRequestApprovalSubject(this.audit, this.notify));
  }
}
