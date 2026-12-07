// The pure rules of the payment reminders (unit C25, US-310): which steps of the rules are due for an invoice, whether
// a due step sends or is skipped and why, and the small date and email helpers the job uses. No Nest, no database.
import { type InvoiceReminderSkipReason, type ReminderStep, reminderStepKey } from '@bos/contracts';

import { shiftDay } from '../../../platform/settings/money.service';

/** What decides one due step of one invoice. */
export interface ReminderFacts {
  switchOn: boolean;
  settled: boolean;
  openHold: boolean;
  openPromise: boolean;
  proofPending: boolean;
  optedOut: boolean;
  recipientCount: number;
  newerStepDue: boolean;
}

/** The first stop rule that matches wins; the order is binding (units/C25.md section 15 item 1). */
export function decideReminder(
  input: ReminderFacts,
): { state: 'sent' } | { state: 'skipped'; skipReason: InvoiceReminderSkipReason } {
  const skip = (skipReason: InvoiceReminderSkipReason) => ({
    state: 'skipped' as const,
    skipReason,
  });
  if (input.settled) return skip('settled');
  if (input.newerStepDue) return skip('superseded');
  if (input.openHold) return skip('on_hold');
  if (input.openPromise) return skip('promise_open');
  if (input.proofPending) return skip('proof_pending');
  if (!input.switchOn) return skip('switched_off');
  if (input.optedOut) return skip('opted_out');
  if (input.recipientCount === 0) return skip('no_recipient');
  return { state: 'sent' };
}

/** A step of the rules that is due for an invoice: its key, its day and whether it makes a task. */
export interface DueStep {
  stepKey: string;
  dueOn: string;
  createTask: boolean;
}

/** The steps whose day (dueDate + offsetDays) is on or before today, oldest day first. */
export function dueSteps(
  dueDate: string,
  steps: readonly ReminderStep[],
  today: string,
): DueStep[] {
  return steps
    .map((s) => ({
      stepKey: reminderStepKey(s.offsetDays),
      dueOn: shiftDay(dueDate, s.offsetDays),
      createTask: s.createTask,
    }))
    .filter((s) => s.dueOn <= today)
    .sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0));
}

/** The hour (0..23) in Asia/Kathmandu at `now`. */
export function kathmanduHour(now: Date): number {
  return Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kathmandu',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(now),
  );
}

/** True when the calendar day `day` (YYYY-MM-DD) is a Saturday. */
export function isSaturday(day: string): boolean {
  return new Date(`${day}T00:00:00Z`).getUTCDay() === 6;
}

/** 'riya@acme.com' gives 'r***@acme.com'. */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at < 1) return '***';
  return `${email[0]}***${email.slice(at)}`;
}
