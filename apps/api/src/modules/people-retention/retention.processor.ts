// The people.retention tick (worker only): every hour it runs the retention run for each entity of each tenant, for
// the current Kathmandu day. A day that already ran is skipped by RetentionService.runFor.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { TenantRunner } from '../../platform/db/tenant-run';
import { RetentionService } from './retention.service';

export const PEOPLE_RETENTION_QUEUE = 'people.retention';
export const PEOPLE_RETENTION_JOB = 'people.retention';
export const PEOPLE_RETENTION_EVERY_MS = 60 * 60_000;

@Processor(PEOPLE_RETENTION_QUEUE)
export class PeopleRetentionProcessor extends WorkerHost {
  private readonly logger = new Logger(PeopleRetentionProcessor.name);

  constructor(
    private readonly runner: TenantRunner,
    private readonly retention: RetentionService,
  ) {
    super();
  }

  process(job: Job): Promise<void> {
    void job;
    throw new Error('not implemented');
  }

  tick(now: Date = new Date()): Promise<void> {
    void [now, this.logger, this.runner, this.retention];
    throw new Error('not implemented');
  }
}

/** Registers the hourly tick. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class PeopleRetentionScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(PEOPLE_RETENTION_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): Promise<void> {
    void this.queue;
    throw new Error('not implemented');
  }
}
