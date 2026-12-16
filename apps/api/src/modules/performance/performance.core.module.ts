// People lane (P7): the performance parts the worker may load (PeopleJobsWorkerModule). No route, no documents
// kernel, no request store. H26 adds its daily steps and the performance_reviews retention handler here.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DocumentsCoreModule } from '../../platform/documents/documents.core.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { PeopleDailyService } from '../employees/people-daily.service';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { PeopleRetentionCoreModule } from '../people-retention/people-retention.core.module';
import { RetentionService } from '../people-retention/retention.service';
import {
  performanceAutoFinaliseStep,
  performanceReminderStep,
} from './moderation/performance.daily';
import { PerformanceReviewsRetentionHandler } from './moderation/performance.retention';
import { PerformanceFinaliseService } from './moderation/review-finalise.service';
import { PerformanceReleaseService } from './moderation/review-release.service';

@Module({
  imports: [
    EmployeesCoreModule,
    PeopleRetentionCoreModule,
    DocumentsCoreModule,
    NotifyModule,
    AuditModule,
  ],
  providers: [
    PerformanceFinaliseService,
    PerformanceReleaseService,
    PerformanceReviewsRetentionHandler,
  ],
  exports: [PerformanceFinaliseService, PerformanceReleaseService],
})
export class PerformanceCoreModule implements OnModuleInit {
  constructor(
    private readonly retention: RetentionService,
    private readonly daily: PeopleDailyService,
    private readonly notify: NotifyService,
    private readonly finalise: PerformanceFinaliseService,
    private readonly handler: PerformanceReviewsRetentionHandler,
  ) {}

  onModuleInit(): void {
    this.retention.registerHandler(this.handler);
    this.daily.registerStep(performanceReminderStep(this.notify));
    this.daily.registerStep(performanceAutoFinaliseStep(this.finalise));
  }
}
