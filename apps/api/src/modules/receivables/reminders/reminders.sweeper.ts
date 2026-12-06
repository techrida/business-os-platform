// The payment reminders job (worker only, unit C25, US-310). Every 15 minutes, for each tenant's default legal entity,
// it reads the entity's reminder rules (setting receivables.reminders) and finds the open invoices with a step of the
// rules that fell due and is not decided yet. Per customer it sends one email about the invoices whose latest due step
// is decided `sent`, and logs every decision (sent, or skipped with the reason) in app.invoice_reminders. A step with
// createTask also plans a collection call for Finance.
//
// When it acts: only once the Kathmandu hour is at or after the rules' sendHour, never on a Saturday when skipSaturday
// is set, and never on a public holiday of the work calendar (H09; a failed calendar read counts as a working day).
// Only the default entity: TenantRunner.forEachTenant passes that one (units/C25.md section 15 item 3).
//
// One transaction per customer: the invoices are locked, the facts re-read under the lock, then the tasks and emails
// are written first and the decision rows last. The partial unique index invoice_reminders_one_auto_step_idx plus the
// row lock make a step decided once, also across two workers: a short insert count throws, and the whole transaction
// (emails and tasks included) rolls back. With the switch outbound.payment_reminders off no email leaves: each step
// that would have sent is logged skipped / switched_off, and its task is still planned.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { type ReminderRules } from '@bos/contracts';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';

import { AuditService } from '../../../platform/audit/audit.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { type Actor, type TxScope } from '../../../platform/db/tx';
import { type TenantSweepResult, TenantRunner } from '../../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../../platform/db/tenant-sweep';
import { NotifyService } from '../../../platform/notify/notify.service';
import { type WorkCalendarService } from '../../work-calendar/work-calendar.service';

export const RECEIVABLES_REMINDERS_QUEUE = 'receivables-reminders';
export const RECEIVABLES_REMINDERS_SWEEP_JOB = 'receivables-reminders.sweep';
/** The job name after the `system:` prefix of the actor id; the audit log shows `system:receivables-reminders`. */
export const RECEIVABLES_REMINDERS_JOB_PREFIX = 'receivables-reminders';
export const RECEIVABLES_REMINDERS_EVERY_MS = 900000;
/** Invoices handled per tenant per run. A larger backlog drains over the following runs. */
export const REMINDERS_BATCH = 500;
/** The Follow-ups page, where a collection call lists. */
export const REMINDER_CALL_LINK = '/activities/';

export const REMINDERS_CLOCK = Symbol('RECEIVABLES_REMINDERS_CLOCK');
export const REMINDERS_CALENDAR = Symbol('RECEIVABLES_REMINDERS_CALENDAR');

export type ReminderCalendar = Pick<WorkCalendarService, 'daysBetween'>;

/** One open invoice the job may remind about. */
export interface ReminderCandidate {
  invoiceId: string;
  customerPartyId: string;
  dueDate: string;
}

/** What the job knows about the tenant's day. */
export interface ReminderDay {
  today: string;
  now: Date;
  rules: ReminderRules;
  switchOn: boolean;
}

export interface RemindersSweepResult {
  sent: number;
  skipped: number;
  tasks: number;
  failed: number;
  /** The tenant sweep itself; the processor fails the job when a tenant failed (R-80). */
  tenants: TenantSweepResult;
}

@Injectable()
export class RemindersSweeper {
  private readonly logger = new Logger(RemindersSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly roles: RoleCache,
    @Inject(REMINDERS_CALENDAR) private readonly calendar: ReminderCalendar,
    @Inject(REMINDERS_CLOCK) private readonly clock: () => Date,
  ) {}

  /** One run over every tenant. A customer that fails is logged and retried on the next run; the rest go on. */
  sweep(): Promise<RemindersSweepResult> {
    throw new Error('not implemented');
  }

  /** Public for the tests. One customer, one transaction. */
  remindCustomer(
    _scope: TxScope,
    _actor: Actor,
    _day: ReminderDay,
    _customerPartyId: string,
    _candidates: readonly ReminderCandidate[],
  ): Promise<Omit<RemindersSweepResult, 'failed' | 'tenants'>> {
    throw new Error('not implemented');
  }
}

@Processor(RECEIVABLES_REMINDERS_QUEUE)
export class RemindersProcessor extends WorkerHost {
  constructor(private readonly sweeper: RemindersSweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === RECEIVABLES_REMINDERS_SWEEP_JOB) {
      const result = await this.sweeper.sweep();
      assertSweepSucceeded(RECEIVABLES_REMINDERS_SWEEP_JOB, result.tenants);
      return;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    throw new Error(`Unknown receivables reminders job: ${job.name}`);
  }
}

/** Registers the 15-minute sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class RemindersScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(RECEIVABLES_REMINDERS_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      RECEIVABLES_REMINDERS_SWEEP_JOB,
      { every: RECEIVABLES_REMINDERS_EVERY_MS },
      { name: RECEIVABLES_REMINDERS_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
