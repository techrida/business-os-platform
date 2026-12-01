import { DocumentsModule } from '../../platform/documents/documents.module';
// Customer project routes reuse the owning modules for transitions, signed links and audit.
import { Module } from '@nestjs/common';
import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { ChangeRequestsModule } from '../change-requests/change-requests.module';
import { PmMilestonesModule } from '../pm/milestones/pm-milestones.module';
import { UatModule } from '../uat/uat.module';
import { ProjectsCaller } from '../projects/projects.caller';
import { PortalProjectsController } from './portal-projects.controller';
import { PortalProjectsService } from './portal-projects.service';
@Module({
  imports: [
    DocumentsModule,
    AuditModule,
    NotifyModule,
    ChangeRequestsModule,
    PmMilestonesModule,
    UatModule,
  ],
  controllers: [PortalProjectsController],
  providers: [ProjectsCaller, PortalProjectsService],
})
export class PortalProjectsModule {}
