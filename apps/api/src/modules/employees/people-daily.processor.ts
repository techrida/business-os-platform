// The people.daily tick (worker only): every hour it runs the registered daily steps for each entity of each tenant,
// for the current Kathmandu day. A day that already ran is skipped by PeopleDailyService.runFor.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { TenantRunner } from '../../platform/db/tenant-run';
import { PeopleDailyService } from './people-daily.service';

export const PEOPLE_DAILY_QUEUE = 'people.daily';
export const PEOPLE_DAILY_JOB = 'people.daily';
export const PEOPLE_DAILY_EVERY_MS = 60 * 60_000;

@Processor(PEOPLE_DAILY_QUEUE)
export class PeopleDailyProcessor extends WorkerHost {
  constructor(
    private readonly runner: TenantRunner,
    private readonly daily: PeopleDailyService,
  ) {
    super();
  }

  process(job: Job): Promise<void> {
    throw new Error('not implemented');
  }

  tick(now?: Date): Promise<void> {
    throw new Error('not implemented');
  }
}

/** Registers the hourly tick. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class PeopleDailyScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(PEOPLE_DAILY_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): Promise<void> {
    throw new Error('not implemented');
  }
}
