// People lane (P7): payroll inputs. Filled by H23; the ports live in PayrollInputsCoreModule (plan names/people/api.md section 2a).
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { AttendanceModule } from '../attendance/attendance.module';
import { AttendancePeriodsService } from '../attendance/periods/periods.service';
import { AdvancesService } from '../expenses/advances/travel-advances.service';
import { ExpensesModule } from '../expenses/expenses.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { LeaveCoreModule } from '../leave/leave.core.module';
import { WorkCalendarModule } from '../work-calendar/work-calendar.module';
import { PayrollManualInputsService } from './manual-inputs.service';
import { PayrollInputsCaller } from './payroll-inputs.caller';
import { PayrollInputsController } from './payroll-inputs.controller';
import { PayrollInputsCoreModule } from './payroll-inputs.core.module';
import { PayrollInputsPort } from './payroll-inputs.port';
import { PayrollRegisterBuilder } from './register-builder';
import { RegisterReopenListener } from './register-reopen.listener';
import { PayrollRegistersService } from './registers.service';

@Module({
  imports: [
    PayrollInputsCoreModule,
    EmployeesCoreModule,
    AttendanceModule,
    LeaveCoreModule,
    WorkCalendarModule,
    ExpensesModule,
    AuditModule,
    NotifyModule,
  ],
  controllers: [PayrollInputsController],
  providers: [
    PayrollInputsCaller,
    PayrollManualInputsService,
    PayrollRegisterBuilder,
    PayrollRegistersService,
    RegisterReopenListener,
  ],
  exports: [PayrollInputsCoreModule],
})
export class PayrollInputsModule implements OnModuleInit {
  constructor(
    private readonly periods: AttendancePeriodsService,
    private readonly listener: RegisterReopenListener,
    private readonly port: PayrollInputsPort,
    private readonly advances: AdvancesService,
  ) {}
  onModuleInit(): void {
    this.periods.registerReopenListener(this.listener);
    this.port.registerAdvanceRecovery(this.advances);
  }
}
