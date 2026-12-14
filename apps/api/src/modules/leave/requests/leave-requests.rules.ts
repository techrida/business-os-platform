import { ConflictException } from '@nestjs/common';
import type { LeaveRequestStatus } from '@bos/contracts';

export const LEAVE_REQUEST_SERIES = 'LV';
export type DayPart = 'full' | 'first_half' | 'second_half';
export const LEAVE_EDITABLE: readonly LeaveRequestStatus[] = ['draft', 'returned'];
export const LEAVE_PENDING: readonly LeaveRequestStatus[] = ['submitted', 'manager_approved'];
export const LEAVE_ON_LEAVE: readonly LeaveRequestStatus[] = ['approved', 'cancel_requested'];
export const LEAVE_LIVE: readonly LeaveRequestStatus[] = [
  'submitted',
  'manager_approved',
  'approved',
  'returned',
  'cancel_requested',
];

export interface LeaveSpan {
  startDate: string;
  endDate: string;
  startPart: DayPart;
  endPart: DayPart;
}

export function partsValid(_span: LeaveSpan): boolean {
  throw new Error('not implemented');
}

export function partOn(_span: LeaveSpan, _day: string): DayPart | null {
  throw new Error('not implemented');
}

export function spansOverlap(_a: LeaveSpan, _b: LeaveSpan): boolean {
  throw new Error('not implemented');
}

export function countedPerDay(
  _days: readonly { date: string; kind: 'workday' | 'half_day' | 'weekend' | 'holiday' }[],
  _span: LeaveSpan,
  _countNonWorkingDays: boolean,
): { date: string; kind: 'workday' | 'half_day' | 'weekend' | 'holiday'; counted: string }[] {
  throw new Error('not implemented');
}

const ruleConflict = (code: string, message: string): ConflictException =>
  new ConflictException({ code, message });

export const leaveTypeNotActive = (): ConflictException =>
  ruleConflict('leave_type_not_active', 'This leave type is not open for requests.');
export const leaveNoRule = (): ConflictException =>
  ruleConflict('leave_type_not_active', 'This leave type has no rule for these dates. Ask HR.');
export const requestNotEditable = (): ConflictException =>
  ruleConflict('leave_request_not_editable', 'This leave request can no longer be changed.');
export const requestStatusInvalid = (): ConflictException =>
  ruleConflict('leave_request_status_invalid', 'This leave request cannot do that now.');
export const leaveOverlap = (): ConflictException =>
  ruleConflict('leave_overlap', 'These dates overlap another leave request for the same person.');
export const balanceShort = (): ConflictException =>
  ruleConflict('leave_balance_short', 'There are not enough days left for this leave.');
export const notEligible = (): ConflictException =>
  ruleConflict('leave_not_eligible', 'This leave type does not apply to this person.');
export const tooLong = (maxDays: number): ConflictException =>
  ruleConflict('leave_too_long', `This leave type allows at most ${maxDays} days in one go.`);
export const halfDayNotAllowed = (): ConflictException =>
  ruleConflict('leave_half_day_not_allowed', 'This leave type does not allow half days.');
export const evidenceRequired = (): ConflictException =>
  ruleConflict(
    'leave_evidence_required',
    'This leave needs the paper: attach it, or HR ticks "Paper seen", before HR can approve.',
  );
export const cancelNeedsRequest = (): ConflictException =>
  ruleConflict('leave_cancel_needs_request', 'This leave has started. Ask HR to cancel it.');
export const retentionNotSet = (): ConflictException =>
  ruleConflict('retention_not_set', 'Set a retention period in Settings > People > Retention first');
