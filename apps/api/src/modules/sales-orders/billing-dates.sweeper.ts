// The billing-dates job (worker only, C20, US-302): every 15 minutes it finds the `date` schedule lines of confirmed
// orders whose planned date is today or earlier in Asia/Kathmandu, marks each one billable with the actor
// `system:billing-dates`, and tells Finance in the bell. When the entity's `billing.auto_draft_dated` is on, it then
// drafts the line's invoice in a second transaction (draft only: it never submits, approves or issues).
//
// Safe to repeat and to run on two workers at once: each line is its own transaction, takes the sales order lock and
// then the line lock (the plan's lock order, as the hand path and Finance's "Draft invoice"), and re-reads the line as
// still planned and due before writing. A second worker that waited for the locks finds it billable and skips it.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { billingScheduleLines, salesOrderRecurrences, salesOrders, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, asc, eq, isNotNull, lte } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import {
  DB,
  type Db,
  type DbTransaction,
  type TenantSweepResult,
} from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { TenantRunner } from '../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../platform/db/tenant-sweep';
import type { Actor, TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { readSetting } from '../../platform/settings/settings.service';
import { InvoiceDraftingService } from '../invoices/invoice-drafting.service';
import { LedgerService } from '../ledger/ledger.service';
import { sendRenewalNotices } from './recurrence/renewal-notice';

export const BILLING_DATES_QUEUE = 'billing-dates';
export const BILLING_DATES_SWEEP_JOB = 'billing-dates.sweep';
/** The audit log shows `system:billing-dates`. */
export const BILLING_DATES_JOB_PREFIX = 'billing-dates';
/** Every 15 minutes (names/commercial/keys.md section 9). The job decides by the Kathmandu day what is due. */
export const BILLING_DATES_EVERY_MS = 900000;
/** Lines handled per tenant per run. A larger backlog drains over the next runs. */
export const BILLING_DATES_BATCH = 500;
export const BILLING_DATES_CLOCK = Symbol('BILLING_DATES_CLOCK');

export interface BillingDatesSweepResult {
  marked: number;
  drafted: number;
  /** forEachTenant's result, `missing` passed through (R-80): the processor fails the job when a tenant failed. */
  tenants: TenantSweepResult;
}

interface DatedLineCandidate {
  tenantId: string;
  organizationId: string;
  salesOrderId: string;
  lineId: string;
}

@Injectable()
export class BillingDatesSweeper {
  private readonly logger = new Logger(BillingDatesSweeper.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tenants: TenantRunner,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly drafting: InvoiceDraftingService,
    @Optional() @Inject(BILLING_DATES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** One run over every tenant. A line that fails is logged and left for the next run; the rest go on. */
  async sweep(): Promise<BillingDatesSweepResult> {
    const today = kathmanduDateString(this.clock());
    let marked = 0;
    let drafted = 0;
    const tenants = await this.tenants.forEachTenant(
      BILLING_DATES_JOB_PREFIX,
      async (tenantScope, actor) => {
        // Every legal entity of the tenant: forEachTenant passes only the default one, so each line then runs in the
        // scope of its own entity.
        const candidates = await this.tenants.runInTenant(tenantScope, actor, (tx) =>
          this.candidates(tx, tenantScope.tenantId, today),
        );
        for (const c of candidates) {
          const scope: TxScope = { tenantId: c.tenantId, organizationId: c.organizationId };
          try {
            const mark = await this.tenants.runInTenant(scope, actor, (tx) =>
              this.markOne(tx, scope, actor, c, today),
            );
            if (mark.outcome === 'marked') marked += 1;
            if (mark.outcome === 'marked' && mark.autoDraft) {
              // Its own transaction after the mark committed: a draft that fails (a tax-code period gap, say) must
              // not roll the mark back, or the line would fail on every run. The line stays billable for Finance.
              try {
                await this.tenants.runInTenant(scope, actor, (tx) =>
                  this.drafting.draftFromScheduleAsSystem(tx, scope, actor, c.lineId),
                );
                drafted += 1;
              } catch (error) {
                this.logger.warn(
                  `billing-dates: draft failed: line=${c.lineId} kind=${error instanceof Error ? error.name : 'error'}`,
                );
              }
            }
          } catch (error) {
            // The line id and a fixed word only: an error message can carry customer data.
            this.logger.error(
              `billing-dates: line failed: line=${c.lineId} kind=${error instanceof Error ? error.name : 'error'}`,
            );
          }
        }
        // P7 C21: the renewal notices of recurring orders. A job scope is the default entity only, so the entities
        // with an active recurrence are read tenant-wide and each runs in its own scope.
        const organizations = await this.tenants.runInTenant(
          tenantScope,
          actor,
          async (tx) =>
            await tx
              .selectDistinct({ organizationId: salesOrderRecurrences.organizationId })
              .from(salesOrderRecurrences)
              .where(
                and(
                  eq(salesOrderRecurrences.tenantId, tenantScope.tenantId),
                  eq(salesOrderRecurrences.status, 'active'),
                ),
              ),
        );
        for (const { organizationId } of organizations) {
          const scope: TxScope = { tenantId: tenantScope.tenantId, organizationId };
          try {
            await this.tenants.runInTenant(
              scope,
              actor,
              async (tx) => await sendRenewalNotices(tx, scope, this.notify, today),
            );
          } catch (error) {
            this.logger.error(
              `billing-dates: renewal notices failed: org=${organizationId} kind=${error instanceof Error ? error.name : 'error'}`,
            );
          }
        }
      },
    );
    return { marked, drafted, tenants };
  }

  /** The tenant's due `date` lines of confirmed orders, across all its legal entities, oldest day first. */
  private async candidates(
    tx: DbTransaction,
    tenantId: string,
    today: string,
  ): Promise<DatedLineCandidate[]> {
    return await tx
      .select({
        tenantId: billingScheduleLines.tenantId,
        organizationId: billingScheduleLines.organizationId,
        salesOrderId: billingScheduleLines.salesOrderId,
        lineId: billingScheduleLines.id,
      })
      .from(billingScheduleLines)
      .innerJoin(
        salesOrders,
        and(
          eq(salesOrders.tenantId, billingScheduleLines.tenantId),
          eq(salesOrders.organizationId, billingScheduleLines.organizationId),
          eq(salesOrders.id, billingScheduleLines.salesOrderId),
        ),
      )
      .where(
        and(
          eq(billingScheduleLines.tenantId, tenantId),
          eq(billingScheduleLines.trigger, 'date'),
          eq(billingScheduleLines.status, 'planned'),
          isNotNull(billingScheduleLines.plannedDate),
          lte(billingScheduleLines.plannedDate, today),
          eq(salesOrders.status, 'confirmed'),
        ),
      )
      .orderBy(asc(billingScheduleLines.plannedDate), asc(billingScheduleLines.id))
      .limit(BILLING_DATES_BATCH);
  }

  /** Marks one line billable under the order and line locks, after re-checking it is still planned and due. */
  private async markOne(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    c: DatedLineCandidate,
    today: string,
  ): Promise<{ outcome: 'marked' | 'skipped'; autoDraft: boolean }> {
    // Plan section 2 lock order: the sales order, then its schedule line. A second worker waits here.
    await this.ledger.lockForMoneyCommand(tx, scope, [
      { rank: 'sales_order', ids: [c.salesOrderId], table: salesOrders },
      { rank: 'schedule_line', ids: [c.lineId], table: billingScheduleLines },
    ]);
    const [order] = await tx
      .select()
      .from(salesOrders)
      .where(scoped(scope).where(salesOrders, eq(salesOrders.id, c.salesOrderId)));
    const [line] = await tx
      .select()
      .from(billingScheduleLines)
      .where(scoped(scope).where(billingScheduleLines, eq(billingScheduleLines.id, c.lineId)));
    const skipped = { outcome: 'skipped', autoDraft: false } as const;
    if (order === undefined || line === undefined) return skipped;
    if (order.status !== 'confirmed' || line.status !== 'planned' || line.trigger !== 'date') {
      return skipped;
    }
    if (line.plannedDate === null || line.plannedDate > today) return skipped;

    const now = this.clock();
    await updateVersioned(tx, salesOrders, order.id, order.version, { updatedAt: now });
    const moved = await tx
      .update(billingScheduleLines)
      .set({
        status: 'billable',
        billableEvidenceDocumentId: null,
        // A foreign key to app.users: the system is recorded as NULL.
        billableMarkedBy: null,
        billableMarkedAt: now,
        updatedAt: now,
        version: line.version + 1,
      })
      .where(
        scoped(scope).where(
          billingScheduleLines,
          and(
            eq(billingScheduleLines.id, line.id),
            eq(billingScheduleLines.status, 'planned'),
            eq(billingScheduleLines.version, line.version),
          ),
        ),
      )
      .returning({ id: billingScheduleLines.id });
    if (moved.length === 0) throw new Error('billing-dates: schedule line changed under the lock');
    await this.audit.record(tx, {
      action: 'sales_order.line_billable',
      entityType: 'sales_orders',
      entityId: order.id,
      before: { lineId: line.id, status: 'planned' },
      after: { lineId: line.id, status: 'billable', trigger: 'date', evidenceDocumentId: null },
      meta: { plannedDate: line.plannedDate, today },
    });
    // Bell only. The dedupe key is per line, so a repeated or rolled-back run never rings twice.
    await this.notify.notifyRole(tx, 'finance', {
      title: `A dated billing line of order ${order.number ?? 'a sales order'} is due`,
      body: `Schedule line ${line.seq} ("${line.label}") reached its date ${line.plannedDate} and is ready to invoice.`,
      link: `/sales-orders/${order.id}`,
      dedupeKey: `billing.line_billable:${line.id}`,
    });
    const { value } = await readSetting(tx, scope, 'billing.auto_draft_dated');
    return { outcome: 'marked', autoDraft: value };
  }
}

@Processor(BILLING_DATES_QUEUE)
export class BillingDatesProcessor extends WorkerHost {
  constructor(private readonly sweeper: BillingDatesSweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === BILLING_DATES_SWEEP_JOB) {
      const result = await this.sweeper.sweep();
      assertSweepSucceeded(BILLING_DATES_SWEEP_JOB, result.tenants);
      return;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    throw new Error(`Unknown billing dates job: ${job.name}`);
  }
}

/** Registers the 15-minute sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class BillingDatesScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(BILLING_DATES_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      BILLING_DATES_SWEEP_JOB,
      { every: BILLING_DATES_EVERY_MS },
      { name: BILLING_DATES_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
