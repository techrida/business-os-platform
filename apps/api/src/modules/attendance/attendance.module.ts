// People lane (P7): attendance routes. API only; the worker imports AttendanceCoreModule.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { AttendanceCoreModule } from './attendance.core.module';
import { AttendanceDeviceUsersService } from './device-users.service';
import { AttendanceDevicesController } from './devices.controller';
import { AttendanceDevicesService } from './devices.service';
import { AttendanceImportsController } from './imports.controller';
import { AttendanceImportsService } from './imports.service';
import { AttendanceShiftsController } from './shifts/shifts.controller';

@Module({
  imports: [AttendanceCoreModule, EmployeesCoreModule, AuditModule],
  controllers: [
    AttendanceShiftsController,
    AttendanceDevicesController,
    AttendanceImportsController,
  ],
  providers: [AttendanceDevicesService, AttendanceDeviceUsersService, AttendanceImportsService],
  exports: [AttendanceCoreModule],
})
export class AttendanceModule {}
