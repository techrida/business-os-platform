// The pure rules of the payment reminders (unit C25, US-310): which steps of the rules are due for an invoice, whether
// a due step sends or is skipped and why, and the small date and email helpers the job uses. No Nest, no database.
import type { InvoiceReminderSkipReason, ReminderStep } from '@bos/contracts';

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
  _input: ReminderFacts,
): { state: 'sent' } | { state: 'skipped'; skipReason: InvoiceReminderSkipReason } {
  throw new Error('not implemented');
}

/** A step of the rules that is due for an invoice: its key, its day and whether it makes a task. */
export interface DueStep {
  stepKey: string;
  dueOn: string;
  createTask: boolean;
}

/** The steps whose day (dueDate + offsetDays) is on or before today, oldest day first. */
export function dueSteps(
  _dueDate: string,
  _steps: readonly ReminderStep[],
  _today: string,
): DueStep[] {
  throw new Error('not implemented');
}

/** The hour (0..23) in Asia/Kathmandu at `now`. */
export function kathmanduHour(_now: Date): number {
  throw new Error('not implemented');
}

/** True when the calendar day `day` (YYYY-MM-DD) is a Saturday. */
export function isSaturday(_day: string): boolean {
  throw new Error('not implemented');
}

/** 'riya@acme.com' gives 'r***@acme.com'. */
export function maskEmail(_email: string): string {
  throw new Error('not implemented');
}
