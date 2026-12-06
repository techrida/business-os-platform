// The API client expiry job (worker only; X-S08 8l): every hour, each tenant's active clients past expires_at become
// `expired`, access is bumped so every API instance refuses them on the next request, and their ZITADEL machine users
// are deactivated after the commit (never inside the transaction).
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { apiClients, users } from '@bos/db';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, eq, lte, sql } from 'drizzle-orm';

import { DB, type Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { READ_ONLY, systemActor, type TxScope, withTx } from '../db/tx';
import { UsersStore } from '../users/users.store';
import { ZitadelAdminClient } from '../users/zitadel-admin.client';
import {
  API_CLIENTS_EXPIRY_EVERY_MS,
  API_CLIENTS_EXPIRY_QUEUE,
  API_CLIENTS_EXPIRY_SWEEP_JOB,
} from './api-clients.constants';

@Injectable()
export class ApiClientsExpirySweeper {
  private readonly logger = new Logger(ApiClientsExpirySweeper.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly users: UsersStore,
    private readonly zitadel: ZitadelAdminClient,
  ) {}

  /** One tenant's run. `now` is a parameter so tests need no waiting. Returns how many clients expired. */
  async runTenant(scope: TxScope, now: Date = new Date()): Promise<number> {
    const actor = systemActor(API_CLIENTS_EXPIRY_SWEEP_JOB);
    const expired = await withTx(this.db, scope, actor, async (tx) => {
      const rows = await tx
        .update(apiClients)
        .set({ status: 'expired', updatedAt: now, version: sql`${apiClients.version} + 1` })
        .where(
          and(
            eq(apiClients.tenantId, scope.tenantId),
            eq(apiClients.status, 'active'),
            lte(apiClients.expiresAt, now),
          ),
        )
        .returning({ id: apiClients.id, userId: apiClients.userId });
      if (rows.length > 0) await this.users.bumpAuthzVersion(tx, scope);
      return rows;
    });
    for (const row of expired) {
      try {
        const [user] = await withTx(
          this.db,
          scope,
          actor,
          async (tx) =>
            await tx
              .select({ zitadelUserId: users.zitadelUserId })
              .from(users)
              .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, row.userId)))
              .limit(1),
          READ_ONLY,
        );
        if (user !== undefined) await this.zitadel.deactivateUser(user.zitadelUserId);
      } catch {
        this.logger.warn('api-clients.expiry: deactivating a machine user failed');
      }
    }
    return expired.length;
  }
}

@Processor(API_CLIENTS_EXPIRY_QUEUE)
export class ApiClientsExpiryProcessor extends WorkerHost {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly sweeper: ApiClientsExpirySweeper,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== API_CLIENTS_EXPIRY_SWEEP_JOB) {
      // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
      throw new Error(`Unknown API client expiry job: ${job.name}`);
    }
    const result = await this.tenants.forEachTenant(API_CLIENTS_EXPIRY_SWEEP_JOB, async (scope) => {
      await this.sweeper.runTenant(scope);
    });
    if (result.failed.length > 0) {
      throw new Error(
        `${API_CLIENTS_EXPIRY_SWEEP_JOB}: ${result.failed.length} of ${result.tenants} tenant(s) failed: ${result.failed
          .map((f) => `${f.tenantId}: ${f.message}`)
          .join('; ')}`,
      );
    }
  }
}

/** Registers the sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class ApiClientsExpiryScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(API_CLIENTS_EXPIRY_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      API_CLIENTS_EXPIRY_SWEEP_JOB,
      { every: API_CLIENTS_EXPIRY_EVERY_MS },
      { name: API_CLIENTS_EXPIRY_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
