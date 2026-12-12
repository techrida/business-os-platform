// Worker-safe half of the employees module: the employee lookups and the people.daily step registry, with no
// HTTP, no step-up and no field cipher. EmployeesModule (API) and EmployeesWorkerModule (worker) both import it,
// and Nest keeps one instance, so a step registered by any module is seen by the one processor.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { PeopleRetentionCoreModule } from '../people-retention/people-retention.core.module';
import { RetentionService } from '../people-retention/retention.service';
import {
  employeeExitStep,
  employeeJobTitleStep,
  employeeRecordIncompleteStep,
} from './employees.daily';
import { EmployeesCaller } from './employees.caller';
import { EmployeeFileRetentionHandler } from './employees.retention';
import { EmployeesService } from './employees.service';
import { PeopleDailyService } from './people-daily.service';
import { ReportingLineService } from './structure/reporting-line.service';
import { StructureReadService } from './structure/structure-read.service';
// Registers the People record reach (H04) wherever the employees module loads, API and worker.
import './employees.reach';

@Module({
  imports: [AuditModule, NotifyModule, PeopleRetentionCoreModule],
  providers: [
    EmployeesService,
    EmployeesCaller,
    PeopleDailyService,
    ReportingLineService,
    StructureReadService,
    EmployeeFileRetentionHandler,
  ],
  exports: [
    EmployeesService,
    EmployeesCaller,
    PeopleDailyService,
    ReportingLineService,
    StructureReadService,
  ],
})
export class EmployeesCoreModule implements OnModuleInit {
  constructor(
    private readonly daily: PeopleDailyService,
    private readonly notify: NotifyService,
    private readonly retention: RetentionService,
    private readonly employeeFileHandler: EmployeeFileRetentionHandler,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.daily.registerStep(employeeExitStep());
    this.daily.registerStep(employeeJobTitleStep());
    this.daily.registerStep(employeeRecordIncompleteStep(this.notify));
    this.retention.registerHandler(this.employeeFileHandler);
  }
}
