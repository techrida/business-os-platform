// The alerts.tick job: once a minute the worker runs every alert rule over every tenant.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { AlertRuleEvaluator } from './alert-rules';
import { ALERTS_QUEUE, ALERTS_TICK_EVERY_MS, ALERTS_TICK_JOB } from './alerts.constants';

@Processor(ALERTS_QUEUE)
export class AlertsProcessor extends WorkerHost {
  private readonly logger = new Logger(AlertsProcessor.name);

  constructor(private readonly evaluator: AlertRuleEvaluator) {
    super();
  }

  async process(job: Job): Promise<void> {
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    if (job.name !== ALERTS_TICK_JOB) throw new Error(`Unknown alerts job: ${job.name}`);
    const r = await this.evaluator.tick();
    // Quiet on a normal minute.
    if (r.occurrences > 0 || r.failedTenants > 0)
      this.logger.log(
        `alerts tick: tenants ${r.tenants}, occurrences ${r.occurrences}, sent ${r.sent}, failed tenants ${r.failedTenants}`,
      );
  }
}

/** Registers the tick. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class AlertsScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(ALERTS_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      ALERTS_TICK_JOB,
      { every: ALERTS_TICK_EVERY_MS },
      { name: ALERTS_TICK_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
