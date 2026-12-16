import { Module } from '@nestjs/common';

import { AlertsModule } from '../../platform/alerts/alerts.module';
import { ServerErrorAlerter } from '../../platform/obs/server-error-alerter';
import { TelemetryController } from './telemetry.controller';

// MetricsService and ServerErrorWatch come from the global ObsModule, TenantRunner from the global DbModule.
// The alerter lives here because this module is in the API process only (app.module.ts), never in the worker.
// It imports AlertsModule on purpose (X-G14): the API is the process that sees the 500s, so it opens the alert
// dedupe store's Valkey connection and posts to Discord itself rather than waiting for a worker sweep.
@Module({
  imports: [AlertsModule],
  controllers: [TelemetryController],
  providers: [ServerErrorAlerter],
})
export class TelemetryModule {}
