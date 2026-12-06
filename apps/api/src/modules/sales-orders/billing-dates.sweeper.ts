// The billing-dates job (worker only, C20, US-302): every 15 minutes it finds the `date` schedule lines of confirmed
// orders whose planned date is today or earlier in Asia/Kathmandu, marks each one billable with the actor
// `system:billing-dates`, and tells Finance in the bell. When the entity's `billing.auto_draft_dated` is on, it then
// drafts the line's invoice in a second transaction (draft only: it never submits, approves or issues).
//
// Safe to repeat and to run on two workers at once: each line is its own transaction, takes the sales order lock and
// then the line lock (the plan's lock order, as the hand path and Finance's "Draft invoice"), and re-reads the line as
// still planned and due before writing. A second worker that waited for the locks finds it billable and skips it.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { billingScheduleLines, salesOrders, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, asc, eq, isNotNull, lte } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction, type TenantSweepResult } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { TenantRunner } from '../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../platform/db/tenant-sweep';
import type { Actor, TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { readSetting } from '../../platform/settings/settings.service';
import { InvoiceDraftingService } from '../invoices/invoice-drafting.service';
import { LedgerService } from '../ledger/ledger.service';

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
  sweep(): Promise<BillingDatesSweepResult> {
    throw new Error('not implemented');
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
