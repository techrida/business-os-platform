// The "My work" tile registry (P7 unit H02): one WorkSummaryService for the whole API, so a tile registered by any
// People module is seen by the work summary route. H10 registers the tasks and timesheets tiles here. Every import is
// worker-safe (no controllers), and none imports EmployeesModule or MeModule, so there is no module cycle.
import { Module, type OnModuleInit } from '@nestjs/common';

import { ApprovalsModule } from '../approvals/approvals.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { WorkSummaryService } from './work-summary.service';
import { TasksTileProvider, TimesheetsTileProvider } from './work-summary.tiles';

@Module({
  imports: [EmployeesCoreModule, ApprovalsModule],
  providers: [WorkSummaryService, TasksTileProvider, TimesheetsTileProvider],
  exports: [WorkSummaryService],
})
export class WorkSummaryModule implements OnModuleInit {
  constructor(
    private readonly summary: WorkSummaryService,
    private readonly tasks: TasksTileProvider,
    private readonly timesheets: TimesheetsTileProvider,
  ) {}

  /** The registry throws on a duplicate, so this runs once, when the module starts. */
  onModuleInit(): void {
    this.summary.registerProvider(this.tasks);
    this.summary.registerProvider(this.timesheets);
  }
}
