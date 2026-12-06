// Maintenance queue (P7 X-C21): one BullMQ queue for timed clean-up jobs. Today it carries one job, the nightly
// sweep that deletes idempotency keys older than 7 days, tenant by tenant. Registered only by
// MaintenanceWorkerModule, which only the worker imports, so the API never consumes these jobs.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { TenantRunner } from '../db/tenant-run';
import { MAINTENANCE_QUEUE } from './queue.constants';

export interface MaintenanceSweepResult {
  tenants: number;
  /** Idempotency keys deleted in this run, all tenants. */
  idempotencyKeysDeleted: number;
  failed: readonly { tenantId: string; message: string }[];
  /** Tenants with no default legal entity: never visited (R-76). */
  missing: readonly string[];
}

@Injectable()
export class MaintenanceSweeper {
  constructor(private readonly tenants: TenantRunner) {}

  /** One run: for every tenant, delete idempotency keys created before `now` minus 7 days. */
  sweep(now: Date = new Date()): Promise<MaintenanceSweepResult> {
    void this.tenants;
    void now;
    throw new Error('not implemented');
  }
}

@Processor(MAINTENANCE_QUEUE)
export class MaintenanceProcessor extends WorkerHost {
  constructor(private readonly sweeper: MaintenanceSweeper) {
    super();
  }

  process(job: Job): Promise<MaintenanceSweepResult> {
    void this.sweeper;
    void job;
    throw new Error('not implemented');
  }
}

@Injectable()
export class MaintenanceScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(MAINTENANCE_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): Promise<void> {
    void this.queue;
    throw new Error('not implemented');
  }
}
