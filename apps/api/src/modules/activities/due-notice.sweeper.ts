// The follow-up due job (worker only, C31; Pack backlog line 729): every 15 minutes it finds the follow-ups due today
// in Asia/Kathmandu (planned activities with an assignee, D39 isPlannedSql) and gives each assignee one bell notice
// "Follow-up due today: <subject>". There is no email for it (names/commercial/keys.md:147).
//
// Once per follow-up and day: the notice's dedupe key names the activity and the day, and NotifyService.notifyUser does
// nothing on a repeated (tenant, user, dedupe_key). A follow-up moved to another day gets one notice on that day. Each
// notice is written in a transaction of the activity's own entity, re-reading the activity first, so a follow-up
// completed, cancelled or handed to someone else since the scan gets nothing, and the notice carries the right entity.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { activities, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, asc, eq, gte, isNotNull, lt } from 'drizzle-orm';

import { type TenantSweepResult, TenantRunner } from '../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../platform/db/tenant-sweep';
import { NotifyService } from '../../platform/notify/notify.service';
import { isPlannedSql } from './activities.types';

export const FOLLOW_UP_DUE_QUEUE = 'follow-up-due';
export const FOLLOW_UP_DUE_SWEEP_JOB = 'follow-up-due.sweep';
/** The audit actor is `system:follow-up-due`. */
export const FOLLOW_UP_DUE_JOB_PREFIX = 'follow-up-due';
export const FOLLOW_UP_DUE_EVERY_MS = 900000;
/** Follow-ups handled per tenant per run. */
export const FOLLOW_UP_DUE_BATCH = 500;
/** The Follow-ups page (`names/commercial/keys.md:147`). */
export const FOLLOW_UP_DUE_LINK = '/activities';

const DAY_MS = 86_400_000;

export interface FollowUpDueResult {
  notified: number;
  failed: number;
  /** The tenant sweep itself; the processor fails the job when a tenant failed (R-80). */
  tenants: TenantSweepResult;
}

@Injectable()
export class FollowUpDueSweeper {
  private readonly logger = new Logger(FollowUpDueSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly notify: NotifyService,
  ) {}

  /** One run over every tenant. A follow-up that fails is logged and retried on the next run; the rest go on. */
  async sweep(now: Date = new Date()): Promise<FollowUpDueResult> {
    // Nepal has no daylight saving, so the Kathmandu day is always 24 hours from its midnight at +05:45.
    const today = kathmanduDateString(now);
    const start = new Date(`${today}T00:00:00+05:45`);
    const end = new Date(start.getTime() + DAY_MS);
    let notified = 0;
    let failed = 0;
    const tenants = await this.tenants.forEachTenant(
      FOLLOW_UP_DUE_JOB_PREFIX,
      async (scope, actor) => {
        // Every entity of the tenant, read once from its default entity's transaction.
        const rows = await this.tenants.runInTenant(
          scope,
          actor,
          async (tx) =>
            await tx
              .select({
                id: activities.id,
                organizationId: activities.organizationId,
                subject: activities.subject,
                assigneeUserId: activities.assigneeUserId,
              })
              .from(activities)
              .where(
                and(
                  eq(activities.tenantId, scope.tenantId),
                  isPlannedSql,
                  isNotNull(activities.assigneeUserId),
                  gte(activities.dueAt, start),
                  lt(activities.dueAt, end),
                ),
              )
              .orderBy(asc(activities.dueAt), asc(activities.id))
              .limit(FOLLOW_UP_DUE_BATCH),
        );
        for (const row of rows) {
          const assigneeUserId = row.assigneeUserId!;
          const entity = { tenantId: scope.tenantId, organizationId: row.organizationId };
          try {
            const sent = await this.tenants.runInTenant(entity, actor, async (tx) => {
              const [still] = await tx
                .select({ id: activities.id })
                .from(activities)
                .where(
                  scoped(entity).where(
                    activities,
                    and(
                      eq(activities.id, row.id),
                      isPlannedSql,
                      eq(activities.assigneeUserId, assigneeUserId),
                    ),
                  ),
                );
              if (still === undefined) return false;
              await this.notify.notifyUser(tx, {
                userId: assigneeUserId,
                title: `Follow-up due today: ${row.subject}`,
                body: `The follow-up "${row.subject}" is due today.`,
                link: FOLLOW_UP_DUE_LINK,
                dedupeKey: `activity.follow_up_due:${row.id}:${today}`,
              });
              return true;
            });
            if (sent) notified += 1;
          } catch (error) {
            failed += 1;
            // The activity id and the error kind only: a message can carry customer data.
            this.logger.error(
              `follow-up due failed: activity=${row.id} kind=${error instanceof Error ? error.name : 'error'}`,
            );
          }
        }
      },
    );
    return { notified, failed, tenants };
  }
}

@Processor(FOLLOW_UP_DUE_QUEUE)
export class FollowUpDueProcessor extends WorkerHost {
  constructor(private readonly sweeper: FollowUpDueSweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === FOLLOW_UP_DUE_SWEEP_JOB) {
      const result = await this.sweeper.sweep();
      assertSweepSucceeded(FOLLOW_UP_DUE_SWEEP_JOB, result.tenants);
      return;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    throw new Error(`Unknown follow-up due job: ${job.name}`);
  }
}

/** Registers the 15-minute sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class FollowUpDueScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(FOLLOW_UP_DUE_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      FOLLOW_UP_DUE_SWEEP_JOB,
      { every: FOLLOW_UP_DUE_EVERY_MS },
      { name: FOLLOW_UP_DUE_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
