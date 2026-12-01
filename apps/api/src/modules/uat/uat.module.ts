import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { NotifyModule } from '../../platform/notify/notify.module';
import { AuditModule } from '../../platform/audit/audit.module';
import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { drizzleTeamLookup } from '../pm/milestones/shared-documents/pm-document-owner.policies';
import { ProjectsModule } from '../projects/projects.module';
import { ProjectsCaller } from '../projects/projects.caller';
import { ProjectsLifecycleService } from '../projects/projects-lifecycle.service';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { UatController } from './uat.controller';
import { UatService } from './uat.service';
import { UatPackageDocumentOwnerPolicy, uatOwnerLoader } from './uat-package-document.policy';
import { UatWaiverApprovalSubject } from './uat-waiver.subject';

@Module({
  imports: [
    NotifyModule,
    AuditModule,
    DocumentsModule,
    ApprovalsModule,
    ProjectsModule,
    SalesOrdersModule,
  ],
  controllers: [UatController],
  providers: [ProjectsCaller, UatService],
  exports: [UatService],
})
export class UatModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly approvals: ApprovalsService,
    private readonly lifecycle: ProjectsLifecycleService,
    private readonly sales: SalesOrdersService,
    private readonly audit: AuditService,
  ) {}
  onModuleInit() {
    this.documents.registerOwner(
      new UatPackageDocumentOwnerPolicy(uatOwnerLoader(this.db), drizzleTeamLookup(this.db)),
    );
    this.approvals.registerSubject(
      new UatWaiverApprovalSubject(this.lifecycle, this.sales, this.audit),
    );
  }
}
