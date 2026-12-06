// Alerts worker module: the gauges, the queue reader, the rule evaluator, its processor and its schedule. Imported only
// by WorkerModule (lead wire PR), so the API process never runs the tick. No controllers (R-10).
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AlertRuleEvaluator } from './alert-rules';
import { ALERTS_QUEUE } from './alerts.constants';
import { OpsGauges } from './alerts.metrics';
import { AlertsModule } from './alerts.module';
import { AlertsProcessor, AlertsScheduler } from './alerts.processor';
import { BullQueueCounts, QUEUE_COUNTS_SOURCE } from './queue-counts';

@Module({
  imports: [AlertsModule, BullModule.registerQueue({ name: ALERTS_QUEUE })],
  providers: [
    OpsGauges,
    BullQueueCounts,
    { provide: QUEUE_COUNTS_SOURCE, useExisting: BullQueueCounts },
    AlertRuleEvaluator,
    AlertsProcessor,
    AlertsScheduler,
  ],
})
export class AlertsWorkerModule {}
