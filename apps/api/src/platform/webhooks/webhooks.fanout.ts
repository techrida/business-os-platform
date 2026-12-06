// The webhook fan-out (unit X-S04): turns new app.domain_events rows into one app.webhook_deliveries row per matching
// active webhook of the same tenant and entity. Runs per tenant (both tables carry the tenant policy).
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';

import type { DbTransaction } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { UNAUDITED_WRITE } from '../db/tx';
import type { Clock } from '../notify/outbox.drainer';
import {
  WEBHOOK_FANOUT_BATCH,
  WEBHOOK_FANOUT_LOOKBACK_HOURS,
  WEBHOOKS_DELIVER_JOB,
  WEBHOOKS_DELIVER_SCHEDULER_ID,
  WEBHOOKS_EVERY_MS,
  WEBHOOKS_FANOUT_JOB,
  WEBHOOKS_FANOUT_SCHEDULER_ID,
  WEBHOOKS_QUEUE,
} from './webhooks.constants';
import { WEBHOOK_CLOCK } from './webhooks.outbound';

export interface WebhookFanoutResult {
  tenants: number;
  failedTenants: number;
  created: number;
}

/**
 * One statement: one delivery per (event, active live webhook of the same tenant and entity, type named by it), only
 * for events since the webhook was created and inside the lookback window. The window filter on occurred_at uses
 * domain_events_tenant_occurred_idx. ON CONFLICT makes two workers at once add nothing twice.
 */
async function fanOutTenant(tx: DbTransaction, tenantId: string, now: Date): Promise<number> {
  const result = await tx.execute<{ id: string }>(sql`
    INSERT INTO app.webhook_deliveries
      (tenant_id, organization_id, subscription_id, event_id, replay_seq, status, next_attempt_at)
    SELECT e.tenant_id, e.organization_id, s.id, e.id, 0, 'pending', ${now.toISOString()}::timestamptz
    FROM app.domain_events e
    JOIN app.webhook_subscriptions s
      ON s.tenant_id = e.tenant_id
     AND s.organization_id = e.organization_id
     AND s.status = 'active'
     AND s.deleted_at IS NULL
     AND e.type = ANY (s.event_types)
     AND e.occurred_at >= s.created_at
    WHERE e.tenant_id = ${tenantId}
      AND e.occurred_at >= ${now.toISOString()}::timestamptz - (${WEBHOOK_FANOUT_LOOKBACK_HOURS}::int * interval '1 hour')
      AND NOT EXISTS (
        SELECT 1 FROM app.webhook_deliveries d
        WHERE d.tenant_id = e.tenant_id AND d.subscription_id = s.id AND d.event_id = e.id AND d.replay_seq = 0
      )
    ORDER BY e.occurred_at
    LIMIT ${WEBHOOK_FANOUT_BATCH}
    ON CONFLICT ON CONSTRAINT webhook_deliveries_tenant_subscription_event_replay_unique DO NOTHING
    RETURNING id`);
  return result.rows.length;
}

@Injectable()
export class WebhookFanout {
  private readonly logger = new Logger(WebhookFanout.name);

  constructor(
    private readonly tenants: TenantRunner,
    @Inject(WEBHOOK_CLOCK) private readonly clock: Clock,
  ) {}

  async sweep(now: Date = this.clock()): Promise<WebhookFanoutResult> {
    let created = 0;
    const sweep = await this.tenants.forEachTenant(WEBHOOKS_FANOUT_JOB, async (scope, actor) => {
      created += await this.tenants.runInTenant(
        scope,
        actor,
        (tx) => fanOutTenant(tx, scope.tenantId, now),
        UNAUDITED_WRITE,
      );
    });
    if (created > 0 || sweep.failed.length > 0) {
      this.logger.log(
        `webhooks fan-out: ${created} new deliveries, ${sweep.failed.length} tenants failed`,
      );
    }
    return { tenants: sweep.tenants, failedTenants: sweep.failed.length, created };
  }
}

/** Registers the two repeating jobs at startup. `upsertJobScheduler` is idempotent across restarts. */
@Injectable()
export class WebhooksScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(WEBHOOKS_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      WEBHOOKS_FANOUT_SCHEDULER_ID,
      { every: WEBHOOKS_EVERY_MS },
      { name: WEBHOOKS_FANOUT_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
    await this.queue.upsertJobScheduler(
      WEBHOOKS_DELIVER_SCHEDULER_ID,
      { every: WEBHOOKS_EVERY_MS },
      { name: WEBHOOKS_DELIVER_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
