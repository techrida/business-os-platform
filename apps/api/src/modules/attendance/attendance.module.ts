import './checkins/checkins.reach';

// People lane (P7): attendance routes. API only; the worker imports AttendanceCoreModule.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { SettingsModule } from '../../platform/settings/settings.module';
import { ApprovalsModule } from '../approvals/approvals.module';
import { ApprovalsService } from '../approvals/requests.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { PeopleRetentionModule } from '../people-retention/people-retention.module';
import { WorkSummaryModule } from '../me/work-summary.module';
import { WorkSummaryService } from '../me/work-summary.service';
import { AttendanceCoreModule } from './attendance.core.module';
import { AttendanceTileProvider } from './attendance.my-work';
import { AttendanceDeviceUsersService } from './device-users.service';
import { AttendanceDevicesController } from './devices.controller';
import { AttendanceDevicesService } from './devices.service';
import { AttendanceImportsController } from './imports.controller';
import { AttendanceImportsService } from './imports.service';
import { AttendanceConsentService } from './checkins/consent.service';
import { AttendanceCheckinsController } from './checkins/checkins.controller';
import { AttendanceCheckinsService } from './checkins/checkins.service';
import { CheckinPhotoOwnerPolicy } from './checkins/checkin-photo.policy';
import { AttendanceShiftsController } from './shifts/shifts.controller';
import { AttendanceDaysController } from './days/attendance-days.controller';
import { AttendanceCorrectionsController } from './corrections/corrections.controller';
import { AttendanceCorrectionsService } from './corrections/corrections.service';
import { AttendanceCorrectionSubject } from './corrections/attendance-correction.subject';
import { AttendanceCorrectionOwnerPolicy } from './corrections/attendance-correction-document.policy';
import { AttendancePeriodsController } from './periods/periods.controller';
import { AttendancePeriodsAdminService } from './periods/periods-admin.service';
import { PeriodReopenSubject } from './periods/period-reopen.subject';
import { AttendanceExceptionsController } from './exceptions/attendance-exceptions.controller';
import { AttendanceExceptionsService } from './exceptions/attendance-exceptions.service';

@Module({
  imports: [
    AttendanceCoreModule,
    EmployeesCoreModule,
    AuditModule,
    PeopleRetentionModule,
    DocumentsModule,
    WorkSummaryModule,
    ApprovalsModule,
    SettingsModule,
  ],
  controllers: [
    AttendanceShiftsController,
    AttendanceDevicesController,
    AttendanceImportsController,
    AttendanceCheckinsController,
    AttendanceDaysController,
    AttendanceExceptionsController,
    AttendanceCorrectionsController,
    AttendancePeriodsController,
  ],
  providers: [
    AttendanceDevicesService,
    AttendanceDeviceUsersService,
    AttendanceImportsService,
    AttendanceConsentService,
    AttendanceCheckinsService,
    CheckinPhotoOwnerPolicy,
    AttendanceTileProvider,
    AttendanceCorrectionsService,
    AttendanceCorrectionSubject,
    AttendanceCorrectionOwnerPolicy,
    AttendancePeriodsAdminService,
    PeriodReopenSubject,
    AttendanceExceptionsService,
  ],
  exports: [AttendanceCoreModule, AttendancePeriodsAdminService],
})
export class AttendanceModule implements OnModuleInit {
  constructor(
    private readonly documents: DocumentsService,
    private readonly workSummary: WorkSummaryService,
    private readonly photoPolicy: CheckinPhotoOwnerPolicy,
    private readonly tile: AttendanceTileProvider,
    private readonly approvals: ApprovalsService,
    private readonly correctionSubject: AttendanceCorrectionSubject,
    private readonly reopenSubject: PeriodReopenSubject,
    private readonly correctionPolicy: AttendanceCorrectionOwnerPolicy,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(this.photoPolicy);
    this.workSummary.registerProvider(this.tile);
    this.approvals.registerSubject(this.correctionSubject);
    this.approvals.registerSubject(this.reopenSubject);
    this.documents.registerOwner(this.correctionPolicy);
  }
}
