// People lane (P7): performance templates and cycles (H24); H25 adds reviews, H26 moderation. API only; the worker
// imports PerformanceCoreModule.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { NotifyModule } from '../../platform/notify/notify.module';
import { EmployeesCoreModule } from '../employees/employees.core.module';
import { WorkSummaryModule } from '../me/work-summary.module';
import { WorkSummaryService } from '../me/work-summary.service';
import { PerformanceCyclesController } from './cycles.controller';
import { PerformanceCyclesService } from './cycles.service';
import { PerformanceCaller } from './performance.caller';
import { PerformanceCoreModule } from './performance.core.module';
import { PerformanceTileProvider } from './performance.my-work';
import { PerformanceReviewOwnerPolicy } from './reviews/performance-review-document.policy';
import { PerformanceGoalsService } from './reviews/review-goals.service';
import { PerformanceReviewPartsService } from './reviews/review-parts.service';
import { PerformanceReviewsController } from './reviews/reviews.controller';
import { PerformanceReviewsService } from './reviews/reviews.service';
import { PerformanceTemplatesController } from './templates.controller';
import { PerformanceTemplatesService } from './templates.service';
import { PerformanceModerationController } from './moderation/moderation.controller';
import { PerformanceModerationService } from './moderation/moderation.service';

@Module({
  imports: [
    PerformanceCoreModule,
    EmployeesCoreModule,
    DocumentsModule,
    NotifyModule,
    AuditModule,
    WorkSummaryModule,
  ],
  controllers: [
    PerformanceTemplatesController,
    PerformanceCyclesController,
    PerformanceReviewsController,
    PerformanceModerationController,
  ],
  providers: [
    PerformanceCaller,
    PerformanceTemplatesService,
    PerformanceCyclesService,
    PerformanceReviewsService,
    PerformanceReviewPartsService,
    PerformanceGoalsService,
    PerformanceReviewOwnerPolicy,
    PerformanceTileProvider,
    PerformanceModerationService,
  ],
  exports: [PerformanceCyclesService, PerformanceReviewsService],
})
export class PerformanceModule implements OnModuleInit {
  constructor(
    private readonly documents: DocumentsService,
    private readonly workSummary: WorkSummaryService,
    private readonly reviewPolicy: PerformanceReviewOwnerPolicy,
    private readonly tile: PerformanceTileProvider,
  ) {}

  onModuleInit(): void {
    this.documents.registerOwner(this.reviewPolicy);
    this.workSummary.registerProvider(this.tile);
  }
}
