// Worker side of the adapter frame: the job that runs queued calls. Imported only by WorkerModule (lead's wire PR).
// No controllers (R-10).
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AlertsModule } from '../alerts/alerts.module';
import { NotifyModule } from '../notify/notify.module';
import { IntegrationCallRunner } from './call-runner';
import { INTEGRATIONS_QUEUE } from './integrations.constants';
import { IntegrationsMetrics } from './integrations.metrics';
import { IntegrationsCoreModule } from './integrations.module';
import { IntegrationsProcessor, IntegrationsScheduler } from './integrations.processor';

/** Worker only (registered in worker.module.ts by the lead). */
@Module({
  imports: [
    IntegrationsCoreModule,
    NotifyModule,
    AlertsModule,
    BullModule.registerQueue({ name: INTEGRATIONS_QUEUE }),
  ],
  providers: [
    IntegrationCallRunner,
    IntegrationsMetrics,
    IntegrationsProcessor,
    IntegrationsScheduler,
  ],
})
export class IntegrationsWorkerModule {}
