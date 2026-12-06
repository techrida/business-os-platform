// Webhooks (unit X-S04): add, change, test, delete webhooks and read and replay their deliveries. Every read and write
// runs in withTx on the caller's entity (both tables carry the tenant policy); the guard's name lookup and the test
// post run between transactions, never inside one.
import { randomUUID } from 'node:crypto';

import {
  type CreateWebhookBody,
  domainEvent,
  type ListWebhookDeliveriesQuery,
  type UpdateWebhookBody,
  type WebhookCreatedDto,
  type WebhookDeliveryDto,
  type WebhookDeliveryStatus,
  type WebhookSubscriptionDto,
  type WebhookTestResultDto,
} from '@bos/contracts';
import { domainEvents, scoped, webhookDeliveries, webhookSubscriptions } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';

import { AuditService } from '../audit/audit.service';
import { DB, type Db } from '../db/db.module';
import { updateVersioned, withIdempotency } from '../db/idempotency';
import { type Actor, type DbTransaction, READ_ONLY, type TxScope, withTx } from '../db/tx';
import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import type { Clock } from '../notify/outbox.drainer';
import { WebhooksCaller } from './webhooks.caller';
import { WEBHOOK_DELETED_ERROR, WEBHOOK_TEST_MESSAGE } from './webhooks.constants';
import {
  postSigned,
  type SignedPostOutcome,
  WEBHOOK_CLOCK,
  WEBHOOK_OUTBOUND,
  type WebhookOutbound,
} from './webhooks.outbound';
import {
  deliveryDto,
  deliveryNotFound,
  describeDeliveryFailure,
  envelopeBody,
  notFinal,
  statusChange,
  subscriptionDto,
  testFailed,
  urlRefused,
  webhookDbError,
  webhookNotFound,
  type WebhookSubscriptionRow,
} from './webhooks.rules';
import { newWebhookSecret, WebhookSecretBox } from './webhooks.secret';

@Injectable()
export class WebhooksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: WebhooksCaller,
    private readonly audit: AuditService,
    private readonly secrets: WebhookSecretBox,
    @Inject(WEBHOOK_OUTBOUND) private readonly outbound: WebhookOutbound,
    @Inject(WEBHOOK_CLOCK) private readonly clock: Clock,
  ) {}

  /** The live webhooks of the caller's entity, by name. */
  list(): Promise<WebhookSubscriptionDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(webhookSubscriptions)
          .where(scoped(scope).where(webhookSubscriptions, isNull(webhookSubscriptions.deletedAt)))
          .orderBy(asc(webhookSubscriptions.name), asc(webhookSubscriptions.id));
        if (rows.length === 0) return [];
        const last = await this.lastDeliveries(
          tx,
          scope.tenantId,
          rows.map((r) => r.id),
        );
        return rows.map((r) => subscriptionDto(r, last.get(r.id) ?? null));
      },
      READ_ONLY,
    );
  }

  /** The only answer that carries the secret. No idempotency key: a stored answer would keep the secret. */
  async create(body: CreateWebhookBody): Promise<WebhookCreatedDto> {
    const { scope, actor } = this.caller.current();
    await this.guardUrl(body.url);
    // The id is made first: it is the secret's cipher context.
    const id = randomUUID();
    const secret = newWebhookSecret();
    const sealed = this.secrets.seal(id, secret);
    let row: WebhookSubscriptionRow;
    try {
      row = await withTx(this.db, scope, actor, async (tx) => {
        const [inserted] = await tx
          .insert(webhookSubscriptions)
          .values({
            id,
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            name: body.name,
            url: body.url,
            secretCiphertext: sealed,
            eventTypes: body.eventTypes,
            createdBy: actor.id,
          })
          .returning();
        if (inserted === undefined) throw new Error('create(): the insert returned no row');
        return inserted;
      });
    } catch (error) {
      throw webhookDbError(error) ?? error;
    }
    return { subscription: subscriptionDto(row, null), secret };
  }

  async update(
    id: string,
    body: UpdateWebhookBody,
    idempotencyKey: string,
  ): Promise<WebhookSubscriptionDto> {
    const { scope, actor } = this.caller.current();
    if (body.url !== undefined) await this.guardUrl(body.url);
    const current = await this.loadLive(scope, actor, id);
    const change = statusChange(current.status, body.status);
    if (change === 'resume') {
      const outcome = await this.testDelivery(
        scope,
        actor,
        current,
        body.url ?? current.url,
        'resume',
      );
      if (!outcome.ok) throw testFailed();
    }
    try {
      return await withTx(
        this.db,
        scope,
        actor,
        async (tx) =>
          (
            await withIdempotency(
              tx,
              { command: 'webhooks.subscription.update', key: idempotencyKey, body: { id, body } },
              async () => {
                await this.lockLive(tx, scope, id);
                const set: Partial<typeof webhookSubscriptions.$inferInsert> = {
                  updatedAt: new Date(),
                };
                if (body.name !== undefined) set.name = body.name;
                if (body.url !== undefined) set.url = body.url;
                if (body.eventTypes !== undefined) set.eventTypes = body.eventTypes;
                if (change === 'pause') set.status = 'paused';
                if (change === 'resume') {
                  set.status = 'active';
                  set.consecutiveFailures = 0;
                  set.disabledReason = null;
                }
                // 409 on a stale version; the auto switch-off bumps it, so a resume prepared before it fails here.
                const row = await updateVersioned(tx, webhookSubscriptions, id, body.version, set);
                const last = await this.lastDeliveries(tx, scope.tenantId, [id]);
                return { status: 200, response: subscriptionDto(row, last.get(id) ?? null) };
              },
            )
          ).response,
      );
    } catch (error) {
      throw webhookDbError(error) ?? error;
    }
  }

  /** Sets deleted_at (the row stays so its deliveries keep their parent) and ends its waiting deliveries. */
  async remove(id: string, idempotencyKey: string): Promise<void> {
    const { scope, actor } = this.caller.current();
    await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        { command: 'webhooks.subscription.remove', key: idempotencyKey, body: { id } },
        async () => {
          await this.lockLive(tx, scope, id);
          await tx
            .update(webhookSubscriptions)
            .set({
              deletedAt: new Date(),
              updatedAt: new Date(),
              version: sql`${webhookSubscriptions.version} + 1`,
            })
            .where(
              and(
                eq(webhookSubscriptions.tenantId, scope.tenantId),
                eq(webhookSubscriptions.id, id),
              ),
            );
          // No notice and no alert for these rows: the administrator asked for this.
          await tx
            .update(webhookDeliveries)
            .set({ status: 'dead', lastError: WEBHOOK_DELETED_ERROR, claimedAt: null })
            .where(
              and(
                eq(webhookDeliveries.tenantId, scope.tenantId),
                eq(webhookDeliveries.subscriptionId, id),
                eq(webhookDeliveries.status, 'pending'),
              ),
            );
          return { status: 204, response: null };
        },
      ),
    );
  }

  async sendTest(id: string): Promise<WebhookTestResultDto> {
    const { scope, actor } = this.caller.current();
    const current = await this.loadLive(scope, actor, id);
    const outcome = await this.testDelivery(scope, actor, current, current.url, 'test');
    return {
      ok: outcome.ok,
      responseStatus: outcome.responseStatus,
      error: outcome.ok ? null : outcome.error,
      durationMs: outcome.durationMs,
    };
  }

  /** Newest first. A deleted webhook's log is 404, like the webhook. */
  async listDeliveries(
    subscriptionId: string,
    query: ListWebhookDeliveriesQuery,
  ): Promise<{ items: WebhookDeliveryDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    await this.loadLive(scope, actor, subscriptionId);
    const where = and(
      scoped(scope).where(webhookDeliveries, eq(webhookDeliveries.subscriptionId, subscriptionId)),
      query.status === undefined ? undefined : eq(webhookDeliveries.status, query.status),
    );
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select({ delivery: webhookDeliveries, eventType: domainEvents.type })
          .from(webhookDeliveries)
          .innerJoin(
            domainEvents,
            and(
              eq(domainEvents.tenantId, webhookDeliveries.tenantId),
              eq(domainEvents.id, webhookDeliveries.eventId),
            ),
          )
          .where(where)
          .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
          .limit(query.limit)
          .offset(query.offset);
        const [counted] = await tx.select({ n: count() }).from(webhookDeliveries).where(where);
        return {
          items: rows.map((r) => deliveryDto(r.delivery, r.eventType)),
          total: counted?.n ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  /** A finished delivery sent again as a new row (the next replay_seq of its pair). Audited. */
  async replay(deliveryId: string, idempotencyKey: string): Promise<WebhookDeliveryDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'webhooks.delivery.replay', key: idempotencyKey, body: { deliveryId } },
        async () => {
          // The lock serialises two replays of one row, so each gets its own replay_seq.
          const [old] = await tx
            .select()
            .from(webhookDeliveries)
            .where(scoped(scope).where(webhookDeliveries, eq(webhookDeliveries.id, deliveryId)))
            .for('update');
          if (old === undefined) throw deliveryNotFound();
          if (old.status !== 'delivered' && old.status !== 'dead') throw notFinal();
          const [sub] = await tx
            .select({ id: webhookSubscriptions.id })
            .from(webhookSubscriptions)
            .where(
              scoped(scope).where(
                webhookSubscriptions,
                and(
                  eq(webhookSubscriptions.id, old.subscriptionId),
                  isNull(webhookSubscriptions.deletedAt),
                ),
              ),
            );
          if (sub === undefined) throw webhookNotFound();
          const [top] = await tx
            .select({ maxSeq: max(webhookDeliveries.replaySeq) })
            .from(webhookDeliveries)
            .where(
              and(
                eq(webhookDeliveries.tenantId, scope.tenantId),
                eq(webhookDeliveries.subscriptionId, old.subscriptionId),
                eq(webhookDeliveries.eventId, old.eventId),
              ),
            );
          const [row] = await tx
            .insert(webhookDeliveries)
            .values({
              tenantId: scope.tenantId,
              organizationId: old.organizationId,
              subscriptionId: old.subscriptionId,
              eventId: old.eventId,
              replaySeq: (top?.maxSeq ?? 0) + 1,
            })
            .returning();
          if (row === undefined) throw new Error('replay(): the insert returned no row');
          await this.audit.record(tx, {
            action: 'webhooks.delivery.replay',
            entityType: 'webhook_delivery',
            entityId: row.id,
            meta: { replayOf: old.id },
          });
          const [event] = await tx
            .select({ type: domainEvents.type })
            .from(domainEvents)
            .where(
              and(eq(domainEvents.tenantId, scope.tenantId), eq(domainEvents.id, old.eventId)),
            );
          if (event === undefined)
            throw new Error('replay(): the event of the delivery is missing');
          return { status: 201, response: deliveryDto(row, event.type) };
        },
      );
      return done.response;
    });
  }

  /** The guard (a DNS lookup) runs before any transaction. */
  private async guardUrl(url: string): Promise<void> {
    try {
      await this.outbound.guard(url);
    } catch (error) {
      if (error instanceof OutboundUrlRefusedError) throw urlRefused();
      throw error;
    }
  }

  private async lastDeliveries(
    db: DbTransaction,
    tenantId: string,
    ids: string[],
  ): Promise<Map<string, { status: WebhookDeliveryStatus; at: Date }>> {
    const rows = await db
      .selectDistinctOn([webhookDeliveries.subscriptionId], {
        subscriptionId: webhookDeliveries.subscriptionId,
        status: webhookDeliveries.status,
        deliveredAt: webhookDeliveries.deliveredAt,
        createdAt: webhookDeliveries.createdAt,
      })
      .from(webhookDeliveries)
      .where(
        and(
          eq(webhookDeliveries.tenantId, tenantId),
          inArray(webhookDeliveries.subscriptionId, ids),
        ),
      )
      .orderBy(webhookDeliveries.subscriptionId, desc(webhookDeliveries.createdAt));
    return new Map(
      rows.map((r) => [r.subscriptionId, { status: r.status, at: r.deliveredAt ?? r.createdAt }]),
    );
  }

  private loadLive(scope: TxScope, actor: Actor, id: string): Promise<WebhookSubscriptionRow> {
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [row] = await tx
          .select()
          .from(webhookSubscriptions)
          .where(
            scoped(scope).where(
              webhookSubscriptions,
              and(eq(webhookSubscriptions.id, id), isNull(webhookSubscriptions.deletedAt)),
            ),
          );
        if (row === undefined) throw webhookNotFound();
        return row;
      },
      READ_ONLY,
    );
  }

  private async lockLive(tx: DbTransaction, scope: TxScope, id: string): Promise<void> {
    const [locked] = await tx
      .select({ id: webhookSubscriptions.id })
      .from(webhookSubscriptions)
      .where(
        scoped(scope).where(
          webhookSubscriptions,
          and(eq(webhookSubscriptions.id, id), isNull(webhookSubscriptions.deletedAt)),
        ),
      )
      .for('update');
    if (locked === undefined) throw webhookNotFound();
  }

  /** One signed test post, outside any transaction, then its own audited record. Stores no delivery row. */
  private async testDelivery(
    scope: TxScope,
    actor: Actor,
    sub: WebhookSubscriptionRow,
    url: string,
    reason: 'test' | 'resume',
  ): Promise<SignedPostOutcome> {
    const payload = domainEvent('webhook.test').payload.parse({ message: WEBHOOK_TEST_MESSAGE });
    const body = envelopeBody({
      id: randomUUID(),
      type: 'webhook.test',
      typeVersion: 1,
      occurredAt: this.clock(),
      entityType: 'webhook_subscription',
      entityId: sub.id,
      payload,
    });
    let outcome: SignedPostOutcome;
    try {
      const secret = this.secrets.open(sub.id, sub.secretCiphertext);
      outcome = await postSigned(this.outbound, {
        url,
        secret,
        body,
        eventType: 'webhook.test',
        deliveryId: 'test',
        nowSeconds: Math.floor(this.clock().getTime() / 1000),
      });
    } catch (error) {
      outcome = {
        ok: false,
        responseStatus: null,
        error: describeDeliveryFailure(error),
        durationMs: 0,
      };
    }
    // No error text in meta: it can quote the receiver.
    await withTx(this.db, scope, actor, (tx) =>
      this.audit.record(tx, {
        action: 'webhooks.subscription.test',
        entityType: 'webhook_subscription',
        entityId: sub.id,
        meta: { ok: outcome.ok, responseStatus: outcome.responseStatus, reason },
      }),
    );
    return outcome;
  }
}
