// People lane (P7): each People unit whose daily steps or retention handlers must register in the worker adds its controller-free <Name>CoreModule to imports here (one line). Imported only by WorkerModule.
// Never import a module with controllers here; import a controller-free <Name>CoreModule (RESOLUTIONS-R3 R-10).
import { Module } from '@nestjs/common';

import { EmployeeDocumentsCoreModule } from '../employee-documents/employee-documents.core.module';
import { ExpensesCoreModule } from '../expenses/expenses.core.module';
import { PerformanceCoreModule } from '../performance/performance.core.module';
import { LeaveCoreModule } from '../leave/leave.core.module';
import { PayrollInputsCoreModule } from '../payroll-inputs/payroll-inputs.core.module';

@Module({
  imports: [
    EmployeeDocumentsCoreModule,
    ExpensesCoreModule,
    PerformanceCoreModule,
    LeaveCoreModule,
    PayrollInputsCoreModule,
  ],
})
export class PeopleJobsWorkerModule {}
