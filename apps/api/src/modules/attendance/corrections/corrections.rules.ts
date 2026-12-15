import type { AttendanceCorrectionKind, AttendanceCorrectionStatus } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { addDays } from '../shifts/shifts.rules';

export const ATTENDANCE_CORRECTION_OWNER_TYPE = 'attendance_correction';
export const CORRECTION_EDITABLE: readonly AttendanceCorrectionStatus[] = ['draft', 'returned'];
export const CORRECTION_OPEN: readonly AttendanceCorrectionStatus[] = [
  'submitted',
  'manager_approved',
];
export const CORRECTION_TIMES_BOTH: readonly AttendanceCorrectionKind[] = [
  'remote_work',
  'on_duty',
];

export interface CorrectionTimesInput {
  workDate: string;
  kind: AttendanceCorrectionKind;
  requestedIn: string | null | undefined;
  requestedOut: string | null | undefined;
}

/** The message of the first broken rule, or null when the input is valid. */
export function checkCorrectionInput(input: CorrectionTimesInput, now: Date): string | null {
  const today = kathmanduDateString(now);
  if (input.workDate > today) return 'A correction can only be for today or an earlier day.';
  const inAt = input.requestedIn ? new Date(input.requestedIn) : null;
  const outAt = input.requestedOut ? new Date(input.requestedOut) : null;
  if (CORRECTION_TIMES_BOTH.includes(input.kind) && (inAt === null || outAt === null))
    return 'Worked remotely and On duty elsewhere need both the start and the end time.';
  if (inAt === null && outAt === null) return 'Give the check-in time, the check-out time or both.';
  if (inAt !== null && outAt !== null && outAt.getTime() <= inAt.getTime())
    return 'The check-out time must be after the check-in time.';
  if (inAt !== null && kathmanduDateString(inAt) !== input.workDate)
    return 'The check-in time must be on the day being corrected.';
  if (
    outAt !== null &&
    kathmanduDateString(outAt) !== input.workDate &&
    kathmanduDateString(outAt) !== addDays(input.workDate, 1)
  )
    return 'The check-out time must be on the day being corrected or the morning after.';
  if (
    (inAt !== null && inAt.getTime() > now.getTime()) ||
    (outAt !== null && outAt.getTime() > now.getTime())
  )
    return 'A correction time cannot be in the future.';
  return null;
}

export function correctionNotFound(): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: 'Attendance correction not found' });
}

export function employeeNotFound(): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: 'Employee not found' });
}

export function correctionNotEditable(): ConflictException {
  return new ConflictException({
    code: 'correction_not_editable',
    message: 'This correction can no longer be changed.',
  });
}

export function correctionStatusInvalid(): ConflictException {
  return new ConflictException({
    code: 'correction_status_invalid',
    message: 'This correction cannot do that now.',
  });
}

export function periodLockedSinceSubmit(): ConflictException {
  return new ConflictException({
    code: 'period_locked',
    message:
      'This day is now in a locked attendance period. Return the correction so it can be sent again.',
  });
}

export function noCorrectionApprover(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'NO_ELIGIBLE_APPROVER',
    message: 'Nobody can approve this correction yet. Ask an administrator to check the approvers.',
  });
}

export function badRequest(message: string): BadRequestException {
  return new BadRequestException({ code: 'bad_request', message });
}
