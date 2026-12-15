import { Module } from '@nestjs/common';

import { AlertsModule } from '../../platform/alerts/alerts.module';
import { ServerErrorAlerter } from '../../platform/obs/server-error-alerter';
import { TelemetryController } from './telemetry.controller';

// MetricsService and ServerErrorWatch come from the global ObsModule, TenantRunner from the global DbModule.
// The alerter lives here because this module is in the API process only (app.module.ts), never in the worker.
@Module({
  imports: [AlertsModule],
  controllers: [TelemetryController],
  providers: [ServerErrorAlerter],
})
export class TelemetryModule {}
