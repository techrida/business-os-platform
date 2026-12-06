// Worker-safe half of the employees module: the employee lookups and the people.daily step registry, with no
// HTTP, no step-up and no field cipher. EmployeesModule (API) and EmployeesWorkerModule (worker) both import it,
// and Nest keeps one instance, so a step registered by any module is seen by the one processor.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { employeeExitStep, employeeRecordIncompleteStep } from './employees.daily';
import { EmployeesCaller } from './employees.caller';
import { EmployeesService } from './employees.service';
import { PeopleDailyService } from './people-daily.service';

@Module({
  imports: [AuditModule, NotifyModule],
  providers: [EmployeesService, EmployeesCaller, PeopleDailyService],
  exports: [EmployeesService, EmployeesCaller, PeopleDailyService],
})
export class EmployeesCoreModule implements OnModuleInit {
  constructor(
    private readonly daily: PeopleDailyService,
    private readonly notify: NotifyService,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.daily.registerStep(employeeExitStep());
    this.daily.registerStep(employeeRecordIncompleteStep(this.notify));
  }
}
