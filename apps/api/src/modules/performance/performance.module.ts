// People lane (P7): performance templates and cycles (H24); H25 adds reviews, H26 moderation. API only; the worker
// imports PerformanceCoreModule.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { PerformanceCyclesController } from './cycles.controller';
import { PerformanceCyclesService } from './cycles.service';
import { PerformanceCaller } from './performance.caller';
import { PerformanceCoreModule } from './performance.core.module';
import { PerformanceTemplatesController } from './templates.controller';
import { PerformanceTemplatesService } from './templates.service';

@Module({
  imports: [PerformanceCoreModule, EmployeesCoreModule, NotifyModule, AuditModule],
  controllers: [PerformanceTemplatesController, PerformanceCyclesController],
  providers: [PerformanceCaller, PerformanceTemplatesService, PerformanceCyclesService],
  exports: [PerformanceCyclesService],
})
export class PerformanceModule {}
