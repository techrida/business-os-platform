// Pure travel advance rules: lifecycle sets, calendar arithmetic, approval facts and API errors.
import {
  type TravelAdvanceStatus,
} from '@bos/contracts';
import { bandFor, Dec, type ApprovalBand, type BandThresholds } from '@bos/money-rules';
import { ConflictException } from '@nestjs/common';

export const TRAVEL_ADVANCE_SERIES = 'ADV';
export const TRAVEL_ADVANCE_OWNER_TYPE_NAME = 'travel_advance';
export const ADVANCE_EDITABLE: readonly TravelAdvanceStatus[] = ['draft', 'returned'];
export const ADVANCE_CANCELLABLE: readonly TravelAdvanceStatus[] = ['draft', 'returned', 'submitted'];
/** Handoff kinds that collect money back; only one may be open or picked per advance. */
export const ADVANCE_COLLECT_KINDS = ['advance_refund_due', 'advance_payroll_recovery'] as const;
export const SETTLEMENT_DUE_NOTICE_DAYS = 3;
export const OVERDUE_NOTICE_EVERY_DAYS = 7;

/** '2026-12-07' + 30 -> '2027-01-06' (AD days, no time zone). */
export function addDaysIso(day: string, days: number): string {
  const t = new Date(`${day}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is before). */
export function daysBetweenIso(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** min(claim reimbursable, outstanding), never below 0.00, as a 2-place string. */
export function appliedAmount(reimbursableNpr: string, outstandingNpr: string): string {
  const amount = Dec.min(new Dec(reimbursableNpr), new Dec(outstandingNpr));
  return (amount.isNegative() ? new Dec(0) : amount).toFixed(2);
}

/** Overdue = a due date before `today` and outstanding above 0.00. */
export function isOverdue(dueDate: string | null, outstandingNpr: string, today: string): boolean {
  return dueDate !== null && dueDate < today && new Dec(outstandingNpr).gt(0);
}

/** The overdue notice goes on day 1 past due and every 7 days after (1, 8, 15, ...). */
export function overdueNoticeDue(dueDate: string, today: string): boolean {
  const days = daysBetweenIso(dueDate, today);
  return days >= 1 && (days - 1) % OVERDUE_NOTICE_EVERY_DAYS === 0;
}

/** The approval facts of an advance (names/people/keys.md:298). overPolicy is always false. */
export function advanceFactsOf(input: {
  amountNpr: string;
  lineManagerUserId: string | null;
  thresholds: BandThresholds;
}): {
  lineManagerUserId: string | null;
  amountNpr: string;
  band: ApprovalBand;
  overPolicy: false;
} {
  return {
    lineManagerUserId: input.lineManagerUserId,
    amountNpr: input.amountNpr,
    band: bandFor(new Dec(input.amountNpr), input.thresholds),
    overPolicy: false,
  };
}

export const advanceNotEditable = () =>
  new ConflictException({
    code: 'advance_not_editable',
    message: 'This advance can no longer be changed.',
  });

export const advanceStatusInvalid = () =>
  new ConflictException({
    code: 'advance_status_invalid',
    message: 'This action is not possible for the advance now.',
  });

export const advanceSettlementDaysUnset = () =>
  new ConflictException({
    code: 'advance_settlement_days_unset',
    message: 'Advances are not set up yet. Ask Finance to set the settlement period.',
  });

export const advanceNotDisbursed = () =>
  new ConflictException({
    code: 'advance_not_disbursed',
    message: 'Only an advance that has been paid out can be settled with a claim.',
  });

export const advanceNothingOutstanding = () =>
  new ConflictException({
    code: 'advance_nothing_outstanding',
    message: 'Nothing is outstanding on this advance for that amount.',
  });

export const advanceNotOverdue = () =>
  new ConflictException({
    code: 'advance_not_overdue',
    message: 'The advance is not overdue yet.',
  });

export const advanceWriteOffDisabled = () =>
  new ConflictException({
    code: 'advance_write_off_disabled',
    message: 'Write-off is switched off. Finance can switch it on in Settings > People > Expenses.',
  });
