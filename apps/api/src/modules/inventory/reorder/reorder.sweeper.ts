// Hourly idempotent reorder evaluation (P7 unit S36), worker process only.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { organizations } from '@bos/db';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { asc, eq } from 'drizzle-orm';

import { NotifyService } from '../../../platform/notify/notify.service';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../../platform/db/tenant-sweep';
import { READ_ONLY } from '../../../platform/db/tx';
import {
  REORDER_EVERY_MS,
  REORDER_JOB_PREFIX,
  REORDER_QUEUE,
  REORDER_SWEEP_JOB,
} from './reorder.rules';
import { ReorderAlertWriter } from './reorder-alerts';

export interface ReorderSweepResult {
  tenants: number;
  entities: number;
  opened: number;
  resolved: number;
  failed: number;
}

@Injectable()
export class ReorderSweeper {
  private readonly logger = new Logger(ReorderSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly alerts: ReorderAlertWriter,
    private readonly notify: NotifyService,
  ) {}

  async sweep(): Promise<ReorderSweepResult> {
    const result: ReorderSweepResult = {
      tenants: 0,
      entities: 0,
      opened: 0,
      resolved: 0,
      failed: 0,
    };
    const failuresByTenant = new Map<string, number>();
    const swept = await this.tenants.forEachTenant(
      REORDER_JOB_PREFIX,
      async (tenantScope, actor) => {
        const orgs = await this.tenants.runInTenant(
          tenantScope,
          actor,
          async (tx) =>
            await tx
              .select({ id: organizations.id })
              .from(organizations)
              .where(eq(organizations.tenantId, tenantScope.tenantId))
              .orderBy(asc(organizations.id)),
          READ_ONLY,
        );
        for (const org of orgs) {
          const scope = { tenantId: tenantScope.tenantId, organizationId: org.id };
          try {
            const evaluation = await this.tenants.runInTenant(scope, actor, async (tx) =>
              this.alerts.evaluate(tx, scope, await this.alerts.loadStates(tx, scope)),
            );
            result.opened += evaluation.opened;
            result.resolved += evaluation.resolved;
            result.entities += 1;
          } catch (error) {
            result.failed += 1;
            failuresByTenant.set(
              tenantScope.tenantId,
              (failuresByTenant.get(tenantScope.tenantId) ?? 0) + 1,
            );
            this.logger.error(
              `reorder sweep failed: tenant=${tenantScope.tenantId} entity=${org.id} kind=${error instanceof Error ? error.name : 'error'}`,
            );
          }
        }
        if ((failuresByTenant.get(tenantScope.tenantId) ?? 0) > 0)
          throw new Error(
            `reorder sweep: ${failuresByTenant.get(tenantScope.tenantId)} entities failed`,
          );
      },
    );
    result.tenants = swept.tenants;
    for (const failure of swept.failed) {
      if (!failuresByTenant.has(failure.tenantId)) result.failed += 1;
    }
    if (result.opened > 0) await this.notify.nudge();
    this.logger.log(
      `reorder sweep: ${result.opened} opened, ${result.resolved} resolved, ${result.failed} failed`,
    );
    assertSweepSucceeded(REORDER_SWEEP_JOB, {
      ...swept,
      failed: swept.failed.map(({ tenantId }) => ({
        tenantId,
        message: 'reorder evaluation failed',
      })),
    });
    return result;
  }
}

@Processor(REORDER_QUEUE)
export class ReorderProcessor extends WorkerHost {
  constructor(private readonly sweeper: ReorderSweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === REORDER_SWEEP_JOB) {
      await this.sweeper.sweep();
      return;
    }
    throw new Error(`Unknown reorder job: ${job.name}`);
  }
}

@Injectable()
export class ReorderScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(REORDER_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      REORDER_SWEEP_JOB,
      { every: REORDER_EVERY_MS },
      { name: REORDER_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
