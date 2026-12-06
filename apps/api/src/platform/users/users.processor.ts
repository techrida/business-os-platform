// Worker side of k-users: the `users` queue's jobs, the 10-minute reconcile schedule and the one-minute lock expiry
// (F1-Q4). Each reconcile run first pins the sign-in lockout policy on the staff orgs.
// Serves the NFR "a lost webhook is repaired within 10 minutes": restAsync has no documented retry,
// so the repeatable reconcile is what makes the mirror eventually correct.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { TenantRunner } from '../db/tenant-run';
import { assertSweepSucceeded } from '../db/tenant-sweep';
import { UserLocks } from './user-locks';
import { UserMirror } from './user-mirror';
import {
  USERS_LOCK_EXPIRY_EVERY_MS,
  USERS_LOCK_EXPIRY_JOB,
  USERS_QUEUE,
  USERS_RECONCILE_EVERY_MS,
  USERS_RECONCILE_JOB,
  USERS_SYNC_JOB,
  type UsersSyncData,
} from './users.constants';

@Processor(USERS_QUEUE)
export class UsersProcessor extends WorkerHost {
  private readonly logger = new Logger(UsersProcessor.name);

  constructor(
    private readonly mirror: UserMirror,
    private readonly locks: UserLocks,
    private readonly tenants: TenantRunner,
  ) {
    super();
  }

  async process(job: Job<UsersSyncData>): Promise<unknown> {
    if (job.name === USERS_SYNC_JOB) {
      let changed = false;
      const result = await this.tenants.forEachTenant(USERS_SYNC_JOB, async () => {
        if (await this.mirror.syncUser(job.data.zitadelUserId)) changed = true;
      });
      assertSweepSucceeded(USERS_SYNC_JOB, result);
      return { changed };
    }
    if (job.name === USERS_LOCK_EXPIRY_JOB) {
      const total = { unlocked: 0, cleared: 0, postponed: 0 };
      const result = await this.tenants.forEachTenant(USERS_LOCK_EXPIRY_JOB, async () => {
        const r = await this.locks.expire();
        total.unlocked += r.unlocked;
        total.cleared += r.cleared;
        total.postponed += r.postponed;
      });
      if (total.unlocked + total.cleared + total.postponed > 0) {
        this.logger.log(
          `users.lock-expiry unlocked=${total.unlocked} cleared=${total.cleared} postponed=${total.postponed}`,
        );
      }
      assertSweepSucceeded(USERS_LOCK_EXPIRY_JOB, result);
      return total;
    }
    if (job.name === USERS_RECONCILE_JOB) {
      const total = { scanned: 0, changed: 0 };
      const result = await this.tenants.forEachTenant(USERS_RECONCILE_JOB, async () => {
        await this.locks.ensureLockoutPolicies();
        const r = await this.mirror.reconcile();
        total.scanned += r.scanned;
        total.changed += r.changed;
        await this.mirror.reopenUnacceptedInvitesOnce();
      });
      this.logger.log(`users.reconcile scanned=${total.scanned} changed=${total.changed}`);
      assertSweepSucceeded(USERS_RECONCILE_JOB, result);
      return total;
    }
    // An unknown job name is a bug; failing keeps it visible.
    throw new Error(`Unknown users job: ${job.name}`);
  }
}

/** Registers the repeatable reconcile and lock expiry. upsertJobScheduler is idempotent across restarts and replicas. */
@Injectable()
export class UsersReconcileScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(USERS_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      USERS_RECONCILE_JOB,
      { every: USERS_RECONCILE_EVERY_MS },
      { name: USERS_RECONCILE_JOB, opts: { removeOnComplete: 10, removeOnFail: 50 } },
    );
    await this.queue.upsertJobScheduler(
      USERS_LOCK_EXPIRY_JOB,
      { every: USERS_LOCK_EXPIRY_EVERY_MS },
      { name: USERS_LOCK_EXPIRY_JOB, opts: { removeOnComplete: 10, removeOnFail: 50 } },
    );
  }
}
