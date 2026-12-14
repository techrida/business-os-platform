import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { userSignIns } from '@bos/db';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, eq, lt } from 'drizzle-orm';

import { TenantRunner } from '../../platform/db/tenant-run';
import { UNAUDITED_WRITE } from '../../platform/db/tx';
import { SIGN_IN_LOG_KEEP_DAYS } from './my-sessions.constants';

export const SIGN_IN_LOG_PRUNE_QUEUE = 'sign-in-log-prune';
export const SIGN_IN_LOG_PRUNE_JOB = 'sign-in-log-prune.sweep';
export const SIGN_IN_LOG_PRUNE_JOB_PREFIX = 'sign-in-log-prune';
export const SIGN_IN_LOG_PRUNE_EVERY_MS = 86_400_000;

export interface SignInLogPruneResult {
  tenants: number;
  deleted: number;
  failed: number;
}

@Injectable()
export class SignInLogPruneSweeper {
  constructor(private readonly tenants: TenantRunner) {}

  async sweep(now: Date = new Date()): Promise<SignInLogPruneResult> {
    const cutoff = new Date(now.getTime() - SIGN_IN_LOG_KEEP_DAYS * 86_400_000);
    let deleted = 0;
    const result = await this.tenants.forEachTenant(
      SIGN_IN_LOG_PRUNE_JOB_PREFIX,
      async (scope, actor) => {
        const rows = await this.tenants.runInTenant(
          scope,
          actor,
          (tx) =>
            tx
              .delete(userSignIns)
              .where(and(eq(userSignIns.tenantId, scope.tenantId), lt(userSignIns.at, cutoff)))
              .returning({ id: userSignIns.id }),
          UNAUDITED_WRITE,
        );
        deleted += rows.length;
      },
    );
    return { tenants: result.tenants, deleted, failed: result.failed.length };
  }
}

@Processor(SIGN_IN_LOG_PRUNE_QUEUE)
export class SignInLogPruneProcessor extends WorkerHost {
  constructor(private readonly sweeper: SignInLogPruneSweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === SIGN_IN_LOG_PRUNE_JOB) {
      await this.sweeper.sweep();
      return;
    }
    throw new Error(`unknown job ${job.name}`);
  }
}

@Injectable()
export class SignInLogPruneScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(SIGN_IN_LOG_PRUNE_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      SIGN_IN_LOG_PRUNE_JOB,
      { every: SIGN_IN_LOG_PRUNE_EVERY_MS },
      { name: SIGN_IN_LOG_PRUNE_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
