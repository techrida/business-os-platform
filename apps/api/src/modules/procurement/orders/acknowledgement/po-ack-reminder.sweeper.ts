// The purchase order acknowledgement reminder (worker only, unit S07). Every hour, for each issued version the vendor
// has not answered after the entity's `procurement.po_ack_reminder_days`, the person who issued it gets one bell
// notice, and the vendor's recipients one email each when "Emails to vendors" is on.
//
// Once per version: the issuer's bell row (dedupe key purchase_order:<id>:ack_reminder:<version>) marks it reminded.
// It is checked and written under the order's row lock, before any email, so two workers never both remind. A version
// answered or replaced meanwhile is skipped.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  notifications,
  parties,
  purchaseOrderAcknowledgements,
  purchaseOrders,
  purchaseOrderVersions,
} from '@bos/db';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, asc, eq, inArray, lt, sql } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { DbTransaction } from '../../../../platform/db/db.module';
import { TenantRunner } from '../../../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../../../platform/db/tenant-sweep';
import { READ_ONLY, type Actor, type TxScope } from '../../../../platform/db/tx';
import { NotifyService } from '../../../../platform/notify/notify.service';
import { SettingsService } from '../../../../platform/settings/settings.service';
import { VendorNoticesService } from '../../vendor-notices.service';
import { vendorEmailsEnabled } from '../../vendor-recipients';
import { PO_AUDIT_ENTITY } from '../purchase-order.rules';
import { REMINDABLE_PO_STATUSES, reminderDedupeKey, reminderDue } from './po-acknowledgement.rules';

export const PO_ACK_REMINDER_QUEUE = 'purchase-order.ack-reminder';
export const PO_ACK_REMINDER_SWEEP_JOB = 'purchase-order.ack-reminder.sweep';
/** The audit log shows `system:purchase-order-ack-reminder`. */
export const PO_ACK_REMINDER_JOB_PREFIX = 'purchase-order-ack-reminder';
export const PO_ACK_REMINDER_EVERY_MS = 60 * 60_000;
/** Orders looked at per tenant and run; a backlog drains over the next runs. */
export const PO_ACK_REMINDER_BATCH = 200;

/** The smallest allowed reminder setting: versions younger than this are never looked at. */
const ONE_DAY_MS = 24 * 60 * 60_000;

export interface PoAckReminderResult {
  reminded: number;
  /** Not due yet for its entity's days, answered meanwhile, or reminded by another run. */
  skipped: number;
  failed: number;
}

interface Candidate {
  tenantId: string;
  id: string;
  organizationId: string;
  versionNo: number;
  issuedAt: Date;
}

@Injectable()
export class PoAckReminderSweeper {
  private readonly logger = new Logger(PoAckReminderSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly settings: SettingsService,
    private readonly notify: NotifyService,
    private readonly audit: AuditService,
    private readonly vendorNotices: VendorNoticesService,
  ) {}

  async sweep(now: Date = new Date()): Promise<PoAckReminderResult> {
    const result: PoAckReminderResult = { reminded: 0, skipped: 0, failed: 0 };
    const tenantSweep = await this.tenants.forEachTenant(
      PO_ACK_REMINDER_JOB_PREFIX,
      async (tenantScope, actor) => {
        const due = await this.tenants.runInTenant(
          tenantScope,
          actor,
          (tx) => this.candidates(tx, tenantScope.tenantId, now),
          READ_ONLY,
        );
        // One after another: each reminder is its own transaction and pooled connection.
        for (const c of due) {
          try {
            result[await this.remindOne(c, actor, now)] += 1;
          } catch (error) {
            result.failed += 1;
            this.logger.error(
              `po ack reminder failed: po=${c.id} kind=${error instanceof Error ? error.name : 'error'}`,
            );
          }
        }
      },
    );
    this.logger.log(
      `po ack reminder: ${result.reminded} reminded, ${result.skipped} skipped, ${result.failed} failed`,
    );
    assertSweepSucceeded(PO_ACK_REMINDER_SWEEP_JOB, tenantSweep);
    // Every candidate had its try; a failed one fails the job so the queue retries it. The dedupe keys make the
    // reminders already sent a no-op on the retry.
    if (result.failed > 0) {
      throw new Error(`${PO_ACK_REMINDER_SWEEP_JOB}: ${result.failed} reminder(s) failed`);
    }
    return result;
  }

  /** Unanswered, unreminded current versions older than a day, oldest first. */
  private async candidates(tx: DbTransaction, tenantId: string, now: Date): Promise<Candidate[]> {
    const a = purchaseOrderAcknowledgements;
    const rows = await tx
      .select({
        id: purchaseOrders.id,
        organizationId: purchaseOrders.organizationId,
        versionNo: purchaseOrders.currentVersion,
        issuedAt: purchaseOrderVersions.createdAt,
      })
      .from(purchaseOrders)
      .innerJoin(
        purchaseOrderVersions,
        and(
          eq(purchaseOrderVersions.tenantId, purchaseOrders.tenantId),
          eq(purchaseOrderVersions.organizationId, purchaseOrders.organizationId),
          eq(purchaseOrderVersions.purchaseOrderId, purchaseOrders.id),
          eq(purchaseOrderVersions.version, purchaseOrders.currentVersion),
        ),
      )
      .where(
        and(
          eq(purchaseOrders.tenantId, tenantId),
          inArray(purchaseOrders.status, [...REMINDABLE_PO_STATUSES]),
          lt(purchaseOrderVersions.createdAt, new Date(now.getTime() - ONE_DAY_MS)),
          sql`NOT EXISTS (SELECT 1 FROM ${a} WHERE ${a.tenantId} = ${purchaseOrders.tenantId}
                AND ${a.organizationId} = ${purchaseOrders.organizationId}
                AND ${a.purchaseOrderId} = ${purchaseOrders.id}
                AND ${a.versionNo} = ${purchaseOrders.currentVersion})`,
          sql`NOT EXISTS (SELECT 1 FROM ${notifications} WHERE ${notifications.tenantId} = ${purchaseOrders.tenantId}
                AND ${notifications.dedupeKey} = 'purchase_order:' || ${purchaseOrders.id} || ':ack_reminder:'
                  || ${purchaseOrders.currentVersion})`,
        ),
      )
      .orderBy(asc(purchaseOrderVersions.createdAt), asc(purchaseOrders.id))
      .limit(PO_ACK_REMINDER_BATCH);
    return rows.map((r) => ({ ...r, tenantId }));
  }

  private async remindOne(c: Candidate, actor: Actor, now: Date): Promise<'reminded' | 'skipped'> {
    const scope: TxScope = { tenantId: c.tenantId, organizationId: c.organizationId };
    // Outside the transaction: SettingsService.get takes its own pooled connection.
    const days = await this.settings.get(scope, 'procurement.po_ack_reminder_days');
    if (!reminderDue(c.issuedAt, days, now)) return 'skipped';
    return this.tenants.runInTenant(scope, actor, async (tx) => {
      // Read on this transaction's own connection, so it never waits for a second one.
      const emailsOn = await vendorEmailsEnabled(tx, scope);
      const [po] = await tx
        .select({
          id: purchaseOrders.id,
          number: purchaseOrders.number,
          status: purchaseOrders.status,
          currentVersion: purchaseOrders.currentVersion,
          vendorId: purchaseOrders.vendorId,
        })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.tenantId, scope.tenantId),
            eq(purchaseOrders.organizationId, scope.organizationId),
            eq(purchaseOrders.id, c.id),
          ),
        )
        .for('update');
      if (
        po === undefined ||
        po.currentVersion !== c.versionNo ||
        !REMINDABLE_PO_STATUSES.includes(po.status)
      ) {
        return 'skipped';
      }
      const [answered] = await tx
        .select({ id: purchaseOrderAcknowledgements.id })
        .from(purchaseOrderAcknowledgements)
        .where(
          and(
            eq(purchaseOrderAcknowledgements.tenantId, scope.tenantId),
            eq(purchaseOrderAcknowledgements.organizationId, scope.organizationId),
            eq(purchaseOrderAcknowledgements.purchaseOrderId, c.id),
            eq(purchaseOrderAcknowledgements.versionNo, c.versionNo),
          ),
        )
        .limit(1);
      if (answered !== undefined) return 'skipped';
      const dedupeKey = reminderDedupeKey(c.id, c.versionNo);
      const [reminded] = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(eq(notifications.tenantId, scope.tenantId), eq(notifications.dedupeKey, dedupeKey)),
        )
        .limit(1);
      if (reminded !== undefined) return 'skipped';
      const [version] = await tx
        .select({
          createdBy: purchaseOrderVersions.createdBy,
          createdAt: purchaseOrderVersions.createdAt,
        })
        .from(purchaseOrderVersions)
        .where(
          and(
            eq(purchaseOrderVersions.tenantId, scope.tenantId),
            eq(purchaseOrderVersions.organizationId, scope.organizationId),
            eq(purchaseOrderVersions.purchaseOrderId, c.id),
            eq(purchaseOrderVersions.version, c.versionNo),
          ),
        );
      if (version === undefined) return 'skipped';
      const [party] = await tx
        .select({ name: parties.legalName })
        .from(parties)
        .where(and(eq(parties.tenantId, scope.tenantId), eq(parties.id, po.vendorId)));
      const vendorName = party?.name ?? 'The vendor';
      await this.notify.notifyUser(tx, {
        userId: version.createdBy,
        title: `Purchase order ${po.number} is not acknowledged`,
        body: `${vendorName} has not acknowledged purchase order ${po.number} after ${days} days.`,
        link: `/procurement/orders/${po.id}`,
        dedupeKey,
      });
      const emailed = await this.vendorNotices.purchaseOrderAckReminder(
        tx,
        scope,
        { id: po.id, number: po.number, vendorId: po.vendorId, versionNo: c.versionNo },
        version.createdAt,
        emailsOn,
      );
      await this.audit.record(tx, {
        action: 'procurement.po.ack_reminder_sent',
        entityType: PO_AUDIT_ENTITY,
        entityId: po.id,
        meta: { versionNo: c.versionNo, days, emailed },
      });
      return 'reminded';
    });
  }
}

@Processor(PO_ACK_REMINDER_QUEUE)
export class PoAckReminderProcessor extends WorkerHost {
  constructor(private readonly sweeper: PoAckReminderSweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === PO_ACK_REMINDER_SWEEP_JOB) {
      await this.sweeper.sweep();
      return;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    throw new Error(`Unknown purchase order ack reminder job: ${job.name}`);
  }
}

/** Registers the hourly sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class PoAckReminderScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(PO_ACK_REMINDER_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      PO_ACK_REMINDER_SWEEP_JOB,
      { every: PO_ACK_REMINDER_EVERY_MS },
      { name: PO_ACK_REMINDER_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
