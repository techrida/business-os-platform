// People lane (P7): attendance. H19 adds shifts and shift assignments; H17, H18, H20, H21 and H22 add the rest.
// API only: the worker never imports this module (it has a controller; RESOLUTIONS-R3 R-10). EmployeesCoreModule only, never
// EmployeesModule, AuthModule or CryptoModule.
import { Module } from '@nestjs/common';

import { EmployeesCoreModule } from '../employees/employees.core.module';
import { AttendanceCaller } from './attendance.caller';
import { ShiftAssignmentsService } from './shifts/shift-assignments.service';
import { AttendanceShiftsController } from './shifts/shifts.controller';
import { ShiftsService } from './shifts/shifts.service';

@Module({
  imports: [EmployeesCoreModule],
  controllers: [AttendanceShiftsController],
  providers: [AttendanceCaller, ShiftsService, ShiftAssignmentsService],
  exports: [ShiftsService],
})
export class AttendanceModule {}
