import './checkins/checkins.reach';

// People lane (P7): attendance routes. API only; the worker imports AttendanceCoreModule.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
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

@Module({
  imports: [
    AttendanceCoreModule,
    EmployeesCoreModule,
    AuditModule,
    PeopleRetentionModule,
    DocumentsModule,
    WorkSummaryModule,
  ],
  controllers: [
    AttendanceShiftsController,
    AttendanceDevicesController,
    AttendanceImportsController,
    AttendanceCheckinsController,
    AttendanceDaysController,
  ],
  providers: [
    AttendanceDevicesService,
    AttendanceDeviceUsersService,
    AttendanceImportsService,
    AttendanceConsentService,
    AttendanceCheckinsService,
    CheckinPhotoOwnerPolicy,
    AttendanceTileProvider,
  ],
  exports: [AttendanceCoreModule],
})
export class AttendanceModule implements OnModuleInit {
  constructor(
    private readonly documents: DocumentsService,
    private readonly workSummary: WorkSummaryService,
    private readonly photoPolicy: CheckinPhotoOwnerPolicy,
    private readonly tile: AttendanceTileProvider,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(this.photoPolicy);
    this.workSummary.registerProvider(this.tile);
  }
}
