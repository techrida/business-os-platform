import { Module } from '@nestjs/common';

import { AlertsModule } from '../../platform/alerts/alerts.module';
import { ServerErrorAlerter } from '../../platform/obs/server-error-alerter';
import { ActivityAdminController } from './activity-admin.controller';
import { DiagAlertsService } from './activity-alerts.service';
import { ActivityFactsService } from './activity-facts.service';
import { ActivityListener } from './activity-listener';
import { ActivityPolicyService } from './activity-policy.service';
import { ActivityQueryService } from './activity-query.service';
import { ActivityRepository } from './activity.repository';
import { ActivityService } from './activity.service';
import { TelemetryController } from './telemetry.controller';

// MetricsService and ServerErrorWatch come from the global ObsModule, TenantRunner from the global DbModule.
// The alerter lives here because this module is in the API process only (app.module.ts), never in the worker.
// It imports AlertsModule on purpose (X-G14): the API is the process that sees the 500s, so it opens the alert
// dedupe store's Valkey connection and posts to Discord itself rather than waiting for a worker sweep.
@Module({
  imports: [AlertsModule],
  controllers: [TelemetryController, ActivityAdminController],
  providers: [
    ServerErrorAlerter,
    ActivityPolicyService,
    ActivityRepository,
    ActivityService,
    ActivityFactsService,
    ActivityListener,
    ActivityQueryService,
    DiagAlertsService,
  ],
  exports: [ActivityPolicyService, ActivityQueryService, DiagAlertsService],
})
export class TelemetryModule {}
