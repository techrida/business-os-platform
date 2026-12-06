// People lane (P7): the performance parts the worker may load (PeopleJobsWorkerModule). No route, no documents
// kernel, no request store. H26 adds its daily steps and the performance_reviews retention handler here.
import { Module } from '@nestjs/common';

import { EmployeesCoreModule } from '../employees/employees.core.module';

@Module({ imports: [EmployeesCoreModule] })
export class PerformanceCoreModule {}
