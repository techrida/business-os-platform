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
import { randomUUID } from 'node:crypto';

import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { type ReminderRules } from '@bos/contracts';
import { activities, invoices, invoiceReminders, openItemBalances, outbox } from '@bos/db';
import { formatMoney, kathmanduDateString } from '@bos/locale';
import { Dec } from '@bos/money-rules';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, asc, eq, gt, inArray, isNotNull, like, lte, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { READ_ONLY, type Actor, type TxScope, type DbTransaction } from '../../../platform/db/tx';
import { type TenantSweepResult, TenantRunner } from '../../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../../platform/db/tenant-sweep';
import { NotifyService } from '../../../platform/notify/notify.service';
import { shiftDay } from '../../../platform/settings/money.service';
import { readSetting } from '../../../platform/settings/settings.service';
import { loadAssignmentParties } from '../../leads/lead-assignee';
import { collectionAssignee } from '../promises/payment-promise.sweeper';
import {
  decideReminder,
  dueSteps,
  isSaturday,
  kathmanduHour,
  maskEmail,
  type DueStep,
} from './reminder-decision';
import { readReminderFacts, readReminderRecipients } from './reminder-recipients';
import { PartyContactsService } from '../../parties/party-contacts.service';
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
  /** Gate snapshot only: the customer transaction must read the switch again (R-96). */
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
    private readonly partyContacts: PartyContactsService,
    @Inject(REMINDERS_CALENDAR) private readonly calendar: ReminderCalendar,
    @Inject(REMINDERS_CLOCK) private readonly clock: () => Date,
  ) {}

  /** One run over every tenant. A customer that fails is logged and retried on the next run; the rest go on. */
  async sweep(): Promise<RemindersSweepResult> {
    const now = this.clock();
    const today = kathmanduDateString(now);
    const hour = kathmanduHour(now);
    const result = { sent: 0, skipped: 0, tasks: 0, failed: 0 };
    const tenants = await this.tenants.forEachTenant(
      RECEIVABLES_REMINDERS_JOB_PREFIX,
      async (scope, actor) => {
        const gate = await this.tenants.runInTenant(
          scope,
          actor,
          async (tx) => {
            const rules = (await readSetting(tx, scope, 'receivables.reminders')).value;
            const switchOn =
              (await readSetting(tx, scope, 'outbound.payment_reminders')).value === true;
            let holiday = false;
            try {
              const [day] = await this.calendar.daysBetween(tx, scope, today, today);
              holiday = day?.kind === 'holiday';
            } catch {
              this.logger.warn(
                'receivables-reminders: calendar read failed; treating today as a working day',
              );
            }
            return { rules, switchOn, holiday };
          },
          READ_ONLY,
        );
        if (
          hour < gate.rules.sendHour ||
          (gate.rules.skipSaturday && isSaturday(today)) ||
          gate.holiday
        )
          return;
        let remaining = REMINDERS_BATCH;
        let afterCustomerId: string | undefined;
        while (remaining > 0) {
          const candidates = await this.tenants.runInTenant(
            scope,
            actor,
            (tx) => this.candidates(tx, scope, today, gate.rules, afterCustomerId, remaining),
            READ_ONLY,
          );
          if (candidates.length === 0) break;
          const groups = new Map<string, ReminderCandidate[]>();
          for (const c of candidates) {
            const group = groups.get(c.customerPartyId) ?? [];
            group.push(c);
            groups.set(c.customerPartyId, group);
          }
          for (const [customerPartyId, group] of groups) {
            // Fully deferred groups spend no decision budget. Advance even if the group failed,
            // so it cannot prevent later customers from being processed in this run.
            afterCustomerId = customerPartyId;
            try {
              const r = await this.remindCustomer(
                scope,
                actor,
                { today, now, rules: gate.rules, switchOn: gate.switchOn },
                customerPartyId,
                group,
              );
              result.sent += r.sent;
              result.skipped += r.skipped;
              result.tasks += r.tasks;
              if (r.sent + r.skipped > 0) remaining -= group.length;
            } catch (error) {
              result.failed++;
              this.logger.warn(
                `receivables-reminders: customer failed: customer=${customerPartyId} kind=${error instanceof Error ? error.name : 'error'}`,
              );
            }
          }
        }
      },
    );
    return { ...result, tenants };
  }

  private async candidates(
    tx: DbTransaction,
    scope: TxScope,
    today: string,
    rules: ReminderRules,
    afterCustomerId: string | undefined,
    limit: number,
  ): Promise<ReminderCandidate[]> {
    const offsets = rules.steps.map((s) => s.offsetDays);
    const lastDueDate = shiftDay(today, -Math.min(...offsets));
    const select = (customerId?: string) =>
      tx
        .select({
          invoiceId: openItemBalances.sourceId,
          customerPartyId: openItemBalances.customerPartyId,
          dueDate: openItemBalances.dueDate,
        })
        .from(openItemBalances)
        .innerJoin(
          invoices,
          and(
            eq(invoices.tenantId, openItemBalances.tenantId),
            eq(invoices.organizationId, openItemBalances.organizationId),
            eq(invoices.id, openItemBalances.sourceId),
          ),
        )
        .where(
          and(
            eq(openItemBalances.tenantId, scope.tenantId),
            eq(openItemBalances.organizationId, scope.organizationId),
            customerId === undefined ? undefined : eq(openItemBalances.customerPartyId, customerId),
            afterCustomerId === undefined
              ? undefined
              : gt(openItemBalances.customerPartyId, afterCustomerId),
            eq(openItemBalances.side, 'receivable'),
            eq(openItemBalances.direction, 'debit'),
            inArray(openItemBalances.sourceType, ['tax_invoice', 'debit_note']),
            gt(openItemBalances.openAmount, '0'),
            isNotNull(openItemBalances.customerPartyId),
            isNotNull(openItemBalances.dueDate),
            lte(openItemBalances.dueDate, lastDueDate),
            eq(invoices.status, 'issued'),
            sql`EXISTS (
          SELECT 1 FROM unnest(${sql.param(offsets)}::int[]) AS o(days)
           WHERE ${openItemBalances.dueDate} + o.days <= ${today}::date
             AND ${openItemBalances.dueDate} + o.days > coalesce((
                   SELECT max(r.due_on) FROM app.invoice_reminders r
                    WHERE r.tenant_id = ${scope.tenantId}::uuid AND r.organization_id = ${scope.organizationId}::uuid
                      AND r.invoice_id = ${openItemBalances.sourceId} AND r.step_key <> 'manual'), '-infinity'::date))`,
          ),
        )
        .orderBy(asc(openItemBalances.customerPartyId), asc(openItemBalances.sourceId));
    let rows = await select().limit(limit + 1);
    const boundary = rows[limit];
    if (boundary !== undefined) {
      const customerId = boundary.customerPartyId;
      if (customerId !== null && rows[0]?.customerPartyId === customerId) {
        // R-96: the first customer alone exceeds the normal limit. Include the full balance in its one email.
        if (limit < REMINDERS_BATCH) return [];
        rows = await select(customerId);
      } else {
        rows = rows.slice(0, limit);
        while (rows[rows.length - 1]?.customerPartyId === customerId) rows.pop();
      }
    }
    return rows.flatMap((r) =>
      r.customerPartyId !== null && r.dueDate !== null
        ? [{ invoiceId: r.invoiceId, customerPartyId: r.customerPartyId, dueDate: r.dueDate }]
        : [],
    );
  }

  /** Public for the tests. One customer, one transaction. */
  remindCustomer(
    scope: TxScope,
    actor: Actor,
    day: ReminderDay,
    customerPartyId: string,
    candidates: readonly ReminderCandidate[],
  ): Promise<Omit<RemindersSweepResult, 'failed' | 'tenants'>> {
    return this.tenants.runInTenant(scope, actor, async (tx) => {
      // R-96: runInTenant takes the tenant audit-chain lock first. Settings writes take the same lock
      // (withTx in SettingsController), so this read and the outbox insert serialize with switch-off.
      const switchOn = (await readSetting(tx, scope, 'outbound.payment_reminders')).value === true;
      const dailyPrefix = `invoice.reminder:${customerPartyId}:${day.today}:`;
      const [alreadyMailed] = await tx
        .select({ id: outbox.id })
        .from(outbox)
        .where(
          and(
            eq(outbox.tenantId, scope.tenantId),
            eq(outbox.organizationId, scope.organizationId),
            like(outbox.dedupeKey, `${dailyPrefix}%`),
          ),
        )
        .limit(1);
      const ids = candidates.map((c) => c.invoiceId);
      const locked = await tx
        .select({ id: invoices.id, number: invoices.number, currency: invoices.currency })
        .from(invoices)
        .where(
          and(
            eq(invoices.tenantId, scope.tenantId),
            eq(invoices.organizationId, scope.organizationId),
            inArray(invoices.id, ids),
          ),
        )
        .orderBy(asc(invoices.id))
        .for('update');
      const byId = new Map(locked.map((r) => [r.id, r]));
      const amounts = await tx
        .select({ invoiceId: openItemBalances.sourceId, amount: openItemBalances.openAmount })
        .from(openItemBalances)
        .where(
          and(
            eq(openItemBalances.tenantId, scope.tenantId),
            eq(openItemBalances.organizationId, scope.organizationId),
            eq(openItemBalances.side, 'receivable'),
            eq(openItemBalances.direction, 'debit'),
            inArray(openItemBalances.sourceType, ['tax_invoice', 'debit_note']),
            inArray(openItemBalances.sourceId, ids),
          ),
        );
      const open = new Map(amounts.map((r) => [r.invoiceId, new Dec(r.amount)]));
      const previous = await tx
        .select({ invoiceId: invoiceReminders.invoiceId, stepKey: invoiceReminders.stepKey })
        .from(invoiceReminders)
        .where(
          and(
            eq(invoiceReminders.tenantId, scope.tenantId),
            eq(invoiceReminders.organizationId, scope.organizationId),
            inArray(invoiceReminders.invoiceId, ids),
            ne(invoiceReminders.stepKey, 'manual'),
          ),
        );
      const decided = new Set(previous.map((r) => `${r.invoiceId}:${r.stepKey}`));
      const facts = await readReminderFacts(tx, scope, customerPartyId, ids);
      const recipients = await readReminderRecipients(
        tx,
        scope,
        this.roles,
        customerPartyId,
        this.partyContacts,
      );
      type Planned = {
        candidate: ReminderCandidate;
        invoice: (typeof locked)[number];
        amount: Dec;
        step: DueStep;
        decision: ReturnType<typeof decideReminder>;
        task: boolean;
        activityId?: string;
      };
      const planned: Planned[] = [];
      for (const candidate of candidates) {
        const invoice = byId.get(candidate.invoiceId);
        if (!invoice) continue;
        const due = dueSteps(candidate.dueDate, day.rules.steps, day.today);
        const latest = due[due.length - 1];
        if (!latest || decided.has(`${candidate.invoiceId}:${latest.stepKey}`)) continue;
        const amount = open.get(candidate.invoiceId) ?? new Dec(0);
        if (amount.lte(0)) {
          planned.push({
            candidate,
            invoice,
            amount,
            step: latest,
            decision: { state: 'skipped', skipReason: 'settled' },
            task: false,
          });
          continue;
        }
        const input = {
          switchOn,
          settled: false,
          openHold: facts.openHoldIds.has(invoice.id),
          openPromise: facts.openPromiseIds.has(invoice.id),
          proofPending: facts.proofPendingCurrencies.has(invoice.currency),
          optedOut: facts.optedOut,
          recipientCount: recipients.length,
        };
        const decision = decideReminder({ ...input, newerStepDue: false });
        // The per-customer/day email already exists. No row or task may claim the later invoice
        // was included: keep it undecided until the next permitted day. Other stop rules still log.
        if (decision.state === 'sent' && alreadyMailed !== undefined) continue;
        for (const step of due.slice(0, -1)) {
          if (!decided.has(`${invoice.id}:${step.stepKey}`))
            planned.push({
              candidate,
              invoice,
              amount,
              step,
              decision: decideReminder({ ...input, newerStepDue: true }),
              task: false,
            });
        }
        const task =
          latest.createTask &&
          (decision.state === 'sent' ||
            ['switched_off', 'opted_out', 'no_recipient'].includes(decision.skipReason));
        planned.push({ candidate, invoice, amount, step: latest, decision, task });
      }
      if (!planned.length) return { sent: 0, skipped: 0, tasks: 0 };
      const tasks = planned.filter((r) => r.task);
      if (tasks.length) {
        const assigneeUserId = collectionAssignee(
          (await loadAssignmentParties(tx, scope)).filter((s) => s.selectable),
          '',
        );
        for (const row of tasks) {
          const activityId = randomUUID();
          const subject = `Collect payment for ${row.invoice.number ?? ''}`;
          const body = `Reminder step: ${row.step.stepKey}. The invoice was due on ${row.candidate.dueDate}.`;
          await tx.insert(activities).values({
            id: activityId,
            ...scope,
            kind: 'collection_call',
            subject,
            body,
            customerId: customerPartyId,
            dueAt: day.now,
            assigneeUserId,
            createdByUserId: null,
          });
          await this.audit.record(tx, {
            action: 'activity.scheduled',
            entityType: 'activities',
            entityId: activityId,
            after: {
              kind: 'collection_call',
              customerId: customerPartyId,
              dueAt: day.now.toISOString(),
              assigneeUserId,
            },
          });
          if (assigneeUserId !== null)
            await this.notify.notifyUser(tx, {
              userId: assigneeUserId,
              title: subject,
              body,
              link: REMINDER_CALL_LINK,
              dedupeKey: `collection_call.planned:${activityId}`,
            });
          row.activityId = activityId;
        }
      }
      const sentRows = planned.filter((r) => r.decision.state === 'sent');
      let outboxId: string | null = null;
      const dedupeOf = (emailNorm: string) => dailyPrefix + emailNorm;
      if (sentRows.length) {
        const sums = new Map<(typeof locked)[number]['currency'], Dec>();
        for (const row of sentRows)
          sums.set(
            row.invoice.currency,
            (sums.get(row.invoice.currency) ?? new Dec(0)).plus(row.amount),
          );
        const data = {
          customerName: facts.customerName,
          invoiceCount: String(sentRows.length),
          invoiceNumbers: sentRows.map((r) => r.invoice.number ?? '').join(', '),
          totalDue: [...sums]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([currency, amount]) => formatMoney(amount.toFixed(2), currency))
            .join(', '),
          oldestDueDate: sentRows.map((r) => r.candidate.dueDate).sort()[0]!,
          linkPath: '/invoices/',
        };
        for (const r of recipients)
          await this.notify.notifyEmail(tx, {
            toEmail: r.email,
            template: 'invoice.reminder',
            data,
            dedupeKey: dedupeOf(r.emailNorm),
          });
        const first = recipients[0];
        if (first) {
          const [mail] = await tx
            .select({ id: outbox.id })
            .from(outbox)
            .where(
              and(
                eq(outbox.tenantId, scope.tenantId),
                eq(outbox.dedupeKey, dedupeOf(first.emailNorm)),
              ),
            )
            .limit(1);
          outboxId = mail?.id ?? null;
        }
        if (outboxId === null) throw new Error('receivables-reminders: missing queued email');
      }
      const values = planned.map((r) => ({
        ...scope,
        invoiceId: r.invoice.id,
        stepKey: r.step.stepKey,
        dueOn: r.step.dueOn,
        state: r.decision.state,
        skipReason: r.decision.state === 'skipped' ? r.decision.skipReason : null,
        outboxId: r.decision.state === 'sent' ? outboxId : null,
        recipients:
          r.decision.state === 'sent'
            ? recipients.map((x) => ({ name: x.name, emailMasked: maskEmail(x.email) }))
            : [],
        sentBy: null,
        overrideReason: null,
        collectionActivityId: r.activityId ?? null,
      }));
      // A whole customer can exceed Postgres's bind-parameter limit (up to 8 decisions per invoice).
      // Bounded statements share this transaction; a short insert rolls back every email, task and row.
      for (let i = 0; i < values.length; i += REMINDERS_BATCH) {
        const batch = values.slice(i, i + REMINDERS_BATCH);
        const rows = await tx
          .insert(invoiceReminders)
          .values(batch)
          .onConflictDoNothing()
          .returning({
            id: invoiceReminders.id,
            invoiceId: invoiceReminders.invoiceId,
            stepKey: invoiceReminders.stepKey,
            state: invoiceReminders.state,
            skipReason: invoiceReminders.skipReason,
          });
        if (rows.length !== batch.length)
          throw new Error('receivables-reminders: step already decided');
        for (const row of rows)
          await this.audit.record(tx, {
            action: row.state === 'sent' ? 'invoice_reminder.sent' : 'invoice_reminder.skipped',
            entityType: 'invoice_reminders',
            entityId: row.id,
            after: {
              invoiceId: row.invoiceId,
              stepKey: row.stepKey,
              state: row.state,
              skipReason: row.skipReason ?? null,
            },
          });
      }
      return {
        sent: sentRows.length,
        skipped: planned.length - sentRows.length,
        tasks: tasks.length,
      };
    });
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
