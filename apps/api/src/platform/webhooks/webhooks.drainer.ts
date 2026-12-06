// The webhook delivery drainer (unit X-S04): a copy of the email outbox drainer (outbox.drainer.ts), run per tenant
// through TenantRunner because app.webhook_deliveries carries the tenant policy. Claim with FOR UPDATE SKIP LOCKED in
// a short transaction, send outside any transaction, settle each row under its claim guard.
//
// One call to drainOnce() is one pass, per tenant:
//   1. reclaim   rows stuck in `sending` past the stale time go back to `pending`; a stuck row with no attempts left
//                is settled `dead` under its old claim, so its dead mark, failure count and notice commit together;
//   2. claim     lock up to 20 due rows of active webhooks and mark them `sending`;
//   3. send      each claimed row through postSigned, OUTSIDE any transaction;
//   4. settle    each row in its own small transaction (`delivered`, back to `pending` with a backoff, or `dead`),
//                only while this worker still holds the claim (see claimGuard).
import {
  WEBHOOK_AUTO_DISABLE_AFTER,
  WEBHOOK_DELIVERY_STATUSES,
  type WebhookDeliveryStatus,
} from '@bos/contracts';
import { domainEvents, webhookDeliveries, webhookSubscriptions } from '@bos/db';
import { Logger } from '@nestjs/common';
import { and, count, eq, inArray, lt, ne, type SQL, sql } from 'drizzle-orm';

import type { AuditService } from '../audit/audit.service';
import type { TenantRunner } from '../db/tenant-run';
import {
  type Actor,
  type DbTransaction,
  type TxOptions,
  type TxScope,
  UNAUDITED_WRITE,
} from '../db/tx';
import type { Clock } from '../notify/outbox.drainer';
import {
  WEBHOOK_CLAIM_BATCH,
  WEBHOOK_DISABLED_REASON,
  WEBHOOK_DELETED_ERROR,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_RECLAIMED_DEAD_ERROR,
  WEBHOOK_STALE_CLAIM_MIN,
  WEBHOOK_TYPE_DROPPED_ERROR,
  WEBHOOKS_DELIVER_JOB,
} from './webhooks.constants';
import { postSigned, type SignedPostOutcome, type WebhookOutbound } from './webhooks.outbound';
import {
  cutLastError,
  describeDeliveryFailure,
  envelopeBody,
  webhookBackoffMinutes,
} from './webhooks.rules';
import type { WebhookSecretBox } from './webhooks.secret';

/** The part of NotifyService the drainer uses; NotifyService is assignable to it (pattern outbox.drainer.ts). */
export interface WebhookNotifier {
  notifyRole(
    tx: DbTransaction,
    role: 'founder',
    n: { title: string; body: string; link: string; dedupeKey: string },
  ): Promise<void>;
}

/** The part of AlertsService the drainer uses. */
export interface WebhookAlerter {
  raise(
    scope: TxScope,
    alert: { rule: 'webhooks.dead'; message: string; dedupeKey: string; correlationId?: string },
  ): Promise<{ sent: boolean }>;
}

export interface WebhookRowsMetric {
  setRows(status: WebhookDeliveryStatus, value: number): void;
}

export interface WebhookDrainResult {
  tenants: number;
  failedTenants: number;
  claimed: number;
  delivered: number;
  /** Attempts that failed, including the ones that turned the row dead. */
  failed: number;
  dead: number;
  /** Webhooks switched off in this pass. */
  disabled: number;
}

interface DeliveryRef {
  id: string;
  tenantId: string;
  organizationId: string;
  subscriptionId: string;
  eventId: string;
  attempts: number;
  /** The claim time the guard matches: this pass's for a claimed row, the lost worker's for a reclaimed dead one. */
  claimedAt?: Date;
  /** The actor forEachTenant gave for this tenant. */
  actor: Actor;
}

type ClaimedRow = {
  id: string;
  organization_id: string;
  subscription_id: string;
  event_id: string;
  attempts: number;
};

interface DeliveryDetail {
  id: string;
  name: string;
  url: string;
  secret: Buffer;
  type: string;
  typeVersion: number;
  occurredAt: Date;
  entityType: string;
  entityId: string;
  payload: unknown;
}

/** The name of an error, never its message (a message can quote the receiver's address). */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

/**
 * The WHERE clause of every update that follows a send (outbox.drainer.ts claimGuard): the row must still be
 * `sending` with this claim's (attempts, claimed_at). A reclaim or a newer claim changes the pair, so a late result
 * of a lost claim updates nothing, and a `delivered` or `dead` row is never moved back.
 */
function claimGuard(ref: DeliveryRef): SQL {
  if (ref.claimedAt === undefined)
    throw new Error(`webhook delivery ${ref.id} has no claim to guard`);
  return and(
    eq(webhookDeliveries.id, ref.id),
    eq(webhookDeliveries.status, 'sending'),
    eq(webhookDeliveries.attempts, ref.attempts),
    eq(webhookDeliveries.claimedAt, ref.claimedAt),
  ) as SQL;
}

export class WebhookDrainer {
  private readonly logger = new Logger(WebhookDrainer.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly outbound: WebhookOutbound,
    private readonly secrets: WebhookSecretBox,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly metrics: WebhookRowsMetric,
    private readonly notify: WebhookNotifier,
    private readonly alerts: WebhookAlerter,
  ) {}

  async drainOnce(): Promise<WebhookDrainResult> {
    const result: WebhookDrainResult = {
      tenants: 0,
      failedTenants: 0,
      claimed: 0,
      delivered: 0,
      failed: 0,
      dead: 0,
      disabled: 0,
    };
    const counts: Record<WebhookDeliveryStatus, number> = {
      pending: 0,
      sending: 0,
      delivered: 0,
      dead: 0,
    };
    const sweep = await this.tenants.forEachTenant(WEBHOOKS_DELIVER_JOB, (scope, actor) =>
      this.drainTenant(scope, actor, result, counts),
    );
    result.tenants = sweep.tenants;
    result.failedTenants = sweep.failed.length;
    for (const status of WEBHOOK_DELIVERY_STATUSES) this.metrics.setRows(status, counts[status]);
    return result;
  }

  private async drainTenant(
    scope: TxScope,
    actor: Actor,
    result: WebhookDrainResult,
    counts: Record<WebhookDeliveryStatus, number>,
  ): Promise<void> {
    // Read per tenant (R-75): a slow earlier tenant must not make this tenant's claims look older than they are.
    const now = this.clock();
    const nowText = now.toISOString();
    const { reclaimedDead, claimed, details, statusCounts } = await this.tenants.runInTenant(
      scope,
      actor,
      async (tx) => {
        const staleBefore = sql`${nowText}::timestamptz - (${WEBHOOK_STALE_CLAIM_MIN}::int * interval '1 minute')`;
        // 1. Reclaim the stuck rows that still have attempts left.
        await tx.execute(sql`
          UPDATE app.webhook_deliveries SET status = 'pending', claimed_at = NULL
          WHERE tenant_id = ${scope.tenantId} AND status = 'sending' AND claimed_at < ${staleBefore}
            AND attempts < ${WEBHOOK_MAX_ATTEMPTS}`);
        // A stuck row with no attempts left keeps its old claim; announceDead settles it under that claim (R-75).
        const stuckDead = await tx
          .select({
            id: webhookDeliveries.id,
            organizationId: webhookDeliveries.organizationId,
            subscriptionId: webhookDeliveries.subscriptionId,
            eventId: webhookDeliveries.eventId,
            attempts: webhookDeliveries.attempts,
            claimedAt: webhookDeliveries.claimedAt,
          })
          .from(webhookDeliveries)
          .where(
            and(
              eq(webhookDeliveries.tenantId, scope.tenantId),
              eq(webhookDeliveries.status, 'sending'),
              lt(webhookDeliveries.claimedAt, staleBefore),
              sql`${webhookDeliveries.attempts} >= ${WEBHOOK_MAX_ATTEMPTS}`,
            ),
          );
        // 1b. End the waiting rows of deleted webhooks. No notice, no alert, no failure count.
        await tx.execute(sql`
          UPDATE app.webhook_deliveries d SET status = 'dead', claimed_at = NULL, last_error = ${WEBHOOK_DELETED_ERROR}
          WHERE d.tenant_id = ${scope.tenantId} AND d.status = 'pending'
            AND EXISTS (SELECT 1 FROM app.webhook_subscriptions s
                        WHERE s.tenant_id = d.tenant_id AND s.id = d.subscription_id AND s.deleted_at IS NOT NULL)`);
        // 1c. End the waiting rows whose event type the webhook no longer lists: an edit after the fan-out must not send
        // an unsubscribed payload to the receiver (review fix). No notice, no alert, no failure count.
        await tx.execute(sql`
          UPDATE app.webhook_deliveries d SET status = 'dead', claimed_at = NULL, last_error = ${WEBHOOK_TYPE_DROPPED_ERROR}
          WHERE d.tenant_id = ${scope.tenantId} AND d.status = 'pending'
            AND EXISTS (SELECT 1 FROM app.webhook_subscriptions s
                        JOIN app.domain_events e ON e.tenant_id = d.tenant_id AND e.id = d.event_id
                        WHERE s.tenant_id = d.tenant_id AND s.id = d.subscription_id AND s.deleted_at IS NULL
                          AND NOT (e.type = ANY (s.event_types)))`);
        // 2. Claim. The lock is on d only: the webhook check is an EXISTS, not a join. It checks the type again, for an
        // edit that commits between 1c and here.
        const claimedRows = await tx.execute<ClaimedRow>(sql`
          UPDATE app.webhook_deliveries SET status = 'sending', claimed_at = ${nowText}::timestamptz,
            attempts = attempts + 1
          WHERE id IN (
            SELECT d.id FROM app.webhook_deliveries d
            WHERE d.tenant_id = ${scope.tenantId} AND d.status = 'pending'
              AND d.next_attempt_at <= ${nowText}::timestamptz
              AND EXISTS (SELECT 1 FROM app.webhook_subscriptions s
                          JOIN app.domain_events e ON e.tenant_id = d.tenant_id AND e.id = d.event_id
                          WHERE s.tenant_id = d.tenant_id AND s.id = d.subscription_id
                            AND s.status = 'active' AND s.deleted_at IS NULL
                            AND e.type = ANY (s.event_types))
            ORDER BY d.next_attempt_at
            LIMIT ${WEBHOOK_CLAIM_BATCH}
            FOR UPDATE SKIP LOCKED)
          RETURNING id, organization_id, subscription_id, event_id, attempts`);
        // 3. What each claimed row needs to be sent.
        const ids = claimedRows.rows.map((r) => r.id);
        const detailRows =
          ids.length === 0
            ? []
            : await tx
                .select({
                  id: webhookDeliveries.id,
                  name: webhookSubscriptions.name,
                  url: webhookSubscriptions.url,
                  secret: webhookSubscriptions.secretCiphertext,
                  type: domainEvents.type,
                  typeVersion: domainEvents.typeVersion,
                  occurredAt: domainEvents.occurredAt,
                  entityType: domainEvents.entityType,
                  entityId: domainEvents.entityId,
                  payload: domainEvents.payload,
                })
                .from(webhookDeliveries)
                .innerJoin(
                  webhookSubscriptions,
                  and(
                    eq(webhookSubscriptions.tenantId, webhookDeliveries.tenantId),
                    eq(webhookSubscriptions.id, webhookDeliveries.subscriptionId),
                  ),
                )
                .innerJoin(
                  domainEvents,
                  and(
                    eq(domainEvents.tenantId, webhookDeliveries.tenantId),
                    eq(domainEvents.id, webhookDeliveries.eventId),
                  ),
                )
                .where(
                  and(
                    eq(webhookDeliveries.tenantId, scope.tenantId),
                    inArray(webhookDeliveries.id, ids),
                    // The claim and this read are two statements: an edit between them that drops the type and
                    // changes the URL must not send the dropped type to the new URL. Step 3b ends such a row
                    // (review fix).
                    sql`${domainEvents.type} = ANY (${webhookSubscriptions.eventTypes})`,
                  ),
                );
        // 3b. A claimed row with no detail had its type dropped between the claim and the read (the composite keys
        // keep the webhook and the event). End it here, while this transaction holds its lock, as step 1c does: no
        // send, no failure count, no notice. Settling it after the commit would leave it to the reclaim on a restart,
        // and the reclaim of a last attempt counts a failure (review fix).
        const detailIds = new Set(detailRows.map((d) => d.id));
        const dropped = ids.filter((id) => !detailIds.has(id));
        if (dropped.length > 0) {
          await tx
            .update(webhookDeliveries)
            .set({ status: 'dead', claimedAt: null, lastError: WEBHOOK_TYPE_DROPPED_ERROR })
            .where(
              and(
                eq(webhookDeliveries.tenantId, scope.tenantId),
                inArray(webhookDeliveries.id, dropped),
              ),
            );
        }
        // 4. The gauge.
        const statusRows = await tx
          .select({ status: webhookDeliveries.status, n: count() })
          .from(webhookDeliveries)
          .where(eq(webhookDeliveries.tenantId, scope.tenantId))
          .groupBy(webhookDeliveries.status);
        return {
          reclaimedDead: stuckDead,
          claimed: claimedRows.rows.filter((r) => detailIds.has(r.id)),
          details: new Map(detailRows.map((d) => [d.id, d])),
          statusCounts: statusRows,
        };
      },
      UNAUDITED_WRITE,
    );

    for (const row of statusCounts) counts[row.status] += row.n;
    result.claimed += claimed.length;
    let delivered = 0;
    let failed = 0;
    let dead = 0;

    for (const row of reclaimedDead) {
      if (row.claimedAt === null) continue;
      const ref: DeliveryRef = {
        id: row.id,
        tenantId: scope.tenantId,
        organizationId: row.organizationId,
        subscriptionId: row.subscriptionId,
        eventId: row.eventId,
        attempts: row.attempts,
        claimedAt: row.claimedAt,
        actor,
      };
      const done = await this.settle(ref.id, () =>
        this.announceDead(ref, WEBHOOK_RECLAIMED_DEAD_ERROR, null),
      );
      if (done !== false) {
        dead += 1;
        if (done.disabled) result.disabled += 1;
      }
    }

    for (const row of claimed) {
      const ref: DeliveryRef = {
        id: row.id,
        tenantId: scope.tenantId,
        organizationId: row.organization_id,
        subscriptionId: row.subscription_id,
        eventId: row.event_id,
        attempts: row.attempts,
        claimedAt: now,
        actor,
      };
      const detail = details.get(row.id);
      // Step 3b ended every claimed row without a detail, inside the claim transaction.
      if (detail === undefined) continue;
      const outcome = await this.attempt(row, detail);
      if (outcome.ok) {
        const responseStatus = outcome.responseStatus;
        if (await this.settle(ref.id, () => this.markDelivered(ref, responseStatus)))
          delivered += 1;
        continue;
      }
      failed += 1;
      const error = cutLastError(outcome.error);
      const responseStatus = outcome.responseStatus;
      if (row.attempts >= WEBHOOK_MAX_ATTEMPTS) {
        const done = await this.settle(ref.id, () => this.announceDead(ref, error, responseStatus));
        if (done !== false) {
          dead += 1;
          if (done.disabled) result.disabled += 1;
        }
      } else {
        await this.settle(ref.id, () => this.markRetry(ref, error, responseStatus));
      }
    }

    result.delivered += delivered;
    result.failed += failed;
    result.dead += dead;
    if (claimed.length > 0 || reclaimedDead.length > 0) {
      this.logger.log(
        `webhooks drain (tenant ${scope.tenantId}): claimed ${claimed.length}, delivered ${delivered}, failed ${failed}, dead ${dead}`,
      );
    }
  }

  /** Open the secret and post the signed envelope. A secret that does not open is a failure, never a post. */
  private async attempt(row: ClaimedRow, detail: DeliveryDetail): Promise<SignedPostOutcome> {
    let secret: string;
    try {
      secret = this.secrets.open(row.subscription_id, detail.secret);
    } catch (error) {
      return {
        ok: false,
        responseStatus: null,
        error: describeDeliveryFailure(error),
        durationMs: 0,
      };
    }
    return postSigned(this.outbound, {
      url: detail.url,
      secret,
      body: envelopeBody({
        id: row.event_id,
        type: detail.type,
        typeVersion: detail.typeVersion,
        occurredAt: detail.occurredAt,
        entityType: detail.entityType,
        entityId: detail.entityId,
        payload: detail.payload,
      }),
      eventType: detail.type,
      deliveryId: row.id,
      nowSeconds: Math.floor(this.clock().getTime() / 1000),
    });
  }

  /** The write for one row, in the delivery's own entity, as the actor forEachTenant gave. */
  private inRowTx<T>(
    ref: DeliveryRef,
    fn: (tx: DbTransaction) => Promise<T>,
    options?: TxOptions,
  ): Promise<T> {
    return this.tenants.runInTenant(
      { tenantId: ref.tenantId, organizationId: ref.organizationId },
      ref.actor,
      fn,
      options,
    );
  }

  /** Audited: it may reset the webhook's failure count. */
  private markDelivered(ref: DeliveryRef, responseStatus: number): Promise<boolean> {
    return this.inRowTx(ref, async (tx) => {
      const updated = await tx
        .update(webhookDeliveries)
        .set({
          status: 'delivered',
          deliveredAt: this.clock(),
          responseStatus,
          claimedAt: null,
          lastError: null,
        })
        .where(and(eq(webhookDeliveries.tenantId, ref.tenantId), claimGuard(ref)))
        .returning({ id: webhookDeliveries.id });
      if (updated.length === 0) return false;
      // The `ne` keeps a healthy webhook from writing an audit row on every delivery.
      await tx
        .update(webhookSubscriptions)
        .set({ consecutiveFailures: 0, updatedAt: new Date() })
        .where(
          and(
            eq(webhookSubscriptions.tenantId, ref.tenantId),
            eq(webhookSubscriptions.id, ref.subscriptionId),
            ne(webhookSubscriptions.consecutiveFailures, 0),
          ),
        );
      return true;
    });
  }

  private markRetry(
    ref: DeliveryRef,
    error: string,
    responseStatus: number | null,
  ): Promise<boolean> {
    return this.inRowTx(
      ref,
      async (tx) => {
        const updated = await tx
          .update(webhookDeliveries)
          .set({
            status: 'pending',
            nextAttemptAt: new Date(
              this.clock().getTime() + webhookBackoffMinutes(ref.attempts) * 60_000,
            ),
            claimedAt: null,
            lastError: error,
            responseStatus,
          })
          .where(and(eq(webhookDeliveries.tenantId, ref.tenantId), claimGuard(ref)))
          .returning({ id: webhookDeliveries.id });
        return updated.length > 0;
      },
      UNAUDITED_WRITE,
    );
  }

  /**
   * Marks the row dead under its claim, counts the failure on the webhook, tells the Founder, and switches the
   * webhook off at the twentieth dead delivery in a row, all in one transaction. The alert goes after the commit.
   * Returns false when the claim was lost: whoever took the row over owns its outcome and its notice.
   */
  private async announceDead(
    ref: DeliveryRef,
    lastError: string,
    responseStatus: number | null,
  ): Promise<false | { disabled: boolean }> {
    const outcome = await this.inRowTx(ref, async (tx) => {
      const updated = await tx
        .update(webhookDeliveries)
        .set({ status: 'dead', claimedAt: null, lastError, responseStatus })
        .where(and(eq(webhookDeliveries.tenantId, ref.tenantId), claimGuard(ref)))
        .returning({ id: webhookDeliveries.id });
      if (updated.length === 0) return { held: false as const };
      const [sub] = await tx
        .update(webhookSubscriptions)
        .set({
          consecutiveFailures: sql`${webhookSubscriptions.consecutiveFailures} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(webhookSubscriptions.tenantId, ref.tenantId),
            eq(webhookSubscriptions.id, ref.subscriptionId),
          ),
        )
        .returning({
          name: webhookSubscriptions.name,
          status: webhookSubscriptions.status,
          failures: webhookSubscriptions.consecutiveFailures,
        });
      const [event] = await tx
        .select({ type: domainEvents.type })
        .from(domainEvents)
        .where(and(eq(domainEvents.tenantId, ref.tenantId), eq(domainEvents.id, ref.eventId)));
      if (sub === undefined || event === undefined) {
        throw new Error(`webhook delivery ${ref.id} lost its webhook or event`);
      }
      const link = `/settings/integrations/webhooks/${ref.subscriptionId}`;
      await this.noticeInSavepoint(tx, ref, {
        title: 'Webhook delivery failed',
        body: `${sub.name}: ${event.type} could not be delivered after ${WEBHOOK_MAX_ATTEMPTS} tries.`,
        link,
        dedupeKey: `webhook.dead:${ref.id}`,
      });
      let disabled = false;
      if (sub.failures >= WEBHOOK_AUTO_DISABLE_AFTER && sub.status === 'active') {
        await tx
          .update(webhookSubscriptions)
          .set({
            status: 'disabled',
            disabledReason: WEBHOOK_DISABLED_REASON,
            version: sql`${webhookSubscriptions.version} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(webhookSubscriptions.tenantId, ref.tenantId),
              eq(webhookSubscriptions.id, ref.subscriptionId),
            ),
          );
        await this.audit.record(tx, {
          action: 'webhooks.subscription.auto_disabled',
          entityType: 'webhook_subscription',
          entityId: ref.subscriptionId,
          meta: { deliveryId: ref.id, consecutiveFailures: sub.failures },
        });
        await this.noticeInSavepoint(tx, ref, {
          title: 'Webhook switched off',
          body: `${sub.name} failed ${WEBHOOK_AUTO_DISABLE_AFTER} times in a row and was switched off.`,
          link,
          dedupeKey: `webhook.disabled:${ref.subscriptionId}:${ref.id}`,
        });
        disabled = true;
      }
      return { held: true as const, disabled, eventType: event.type };
    });
    if (!outcome.held) return false;
    this.logger.error(`webhook delivery ${ref.id} is dead (event ${outcome.eventType})`);
    await this.alerts.raise(
      { tenantId: ref.tenantId, organizationId: ref.organizationId },
      {
        rule: 'webhooks.dead',
        message: `A webhook delivery failed every retry and was marked dead. Delivery ${ref.id}.`,
        dedupeKey: `webhooks.dead:${ref.id}`,
        correlationId: ref.actor.correlationId,
      },
    );
    return { disabled: outcome.disabled };
  }

  /** A savepoint: if the notice fails, only the notice rolls back (outbox.drainer.ts notifyFounder). */
  private async noticeInSavepoint(
    tx: DbTransaction,
    ref: DeliveryRef,
    n: { title: string; body: string; link: string; dedupeKey: string },
  ): Promise<void> {
    try {
      await tx.transaction((sp) => this.notify.notifyRole(sp, 'founder', n));
    } catch (error) {
      this.logger.error(
        `could not notify the founder about dead webhook delivery ${ref.id}: ${errorName(error)}`,
      );
    }
  }

  /**
   * Runs one row's settle; a failure is logged and the pass goes on. `fn` returns false when the claim was lost;
   * that is logged and nothing is overwritten.
   */
  private async settle<T>(id: string, fn: () => Promise<T | false>): Promise<T | false> {
    try {
      const done = await fn();
      if (done === false) {
        this.logger.warn(
          `webhook delivery ${id} was claimed by another worker, its result is dropped`,
        );
      }
      return done;
    } catch (error) {
      this.logger.error(`could not update webhook delivery ${id}: ${errorName(error)}`);
      return false;
    }
  }
}
