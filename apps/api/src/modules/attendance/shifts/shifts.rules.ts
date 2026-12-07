// Pure pieces of the shifts module (P7 unit H19): shift validation, AD day helpers and the error shapes. No I/O.
import { type ShiftInput } from '@bos/contracts';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';

import { pgError } from '../../invoices/invoice-support';

/** How many days back a saved assignment or a changed shift queues days for recalculation. */
export const SHIFTS_RECALC_LOOKBACK_DAYS = 62;

export const badRequest = (message: string) =>
  new BadRequestException({ code: 'bad_request', message });
export const conflict = (message: string) => new ConflictException({ code: 'conflict', message });
export const notFound = (what: string) =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });
export const shiftNameTaken = () =>
  new ConflictException({
    code: 'shift_name_taken',
    message: 'An active shift already has this name.',
  });
export const assignmentOverlap = () =>
  new ConflictException({
    code: 'assignment_overlap',
    message: 'This person already has a shift on one of these weekdays in these dates.',
  });

/** The 409 for a refusal by the shifts constraints or the guard; undefined for any other error. */
export function shiftsDbError(error: unknown): HttpException | undefined {
  if (error instanceof HttpException) return undefined;
  const e = pgError(error);
  if (e?.code === '23505' && e.constraint === 'shifts_tenant_org_active_name_unique') {
    return shiftNameTaken();
  }
  if (e?.code === '23514' && e.constraint === 'shift_assignments_no_overlap') {
    return assignmentOverlap();
  }
  return undefined;
}

/** 'HH:mm' or 'HH:mm:ss' to minutes after midnight. */
export function minutesOf(time: string): number {
  const [h, m] = time.split(':');
  return Number(h) * 60 + Number(m);
}

/** The database reads `time` back as 'HH:mm:ss'; the API answers 'HH:mm'. */
export function toWallTime(dbTime: string): string {
  return dbTime.slice(0, 5);
}

/** The derived midnight flag and the error message of the first broken rule, or null when the input is valid. */
export function checkShift(input: ShiftInput): { crossesMidnight: boolean; error: string | null } {
  const start = minutesOf(input.startTime);
  const end = minutesOf(input.endTime);
  if (start === end) {
    return { crossesMidnight: false, error: 'A shift cannot start and end at the same time.' };
  }
  const crossesMidnight = end < start;
  const span = crossesMidnight ? end + 1440 - start : end - start;
  const fail = (error: string) => ({ crossesMidnight, error });
  if (input.breakMinutes >= span) return fail('The break must be shorter than the shift.');
  if (input.graceInMinutes >= span) {
    return fail('Grace for coming in late must be shorter than the shift.');
  }
  if (input.graceOutMinutes >= span) {
    return fail('Grace for leaving early must be shorter than the shift.');
  }
  if (input.halfDayMinutes <= 0) return fail('A half day must be longer than 0 minutes.');
  if (input.fullDayMinutes < input.halfDayMinutes) {
    return fail('A full day cannot be shorter than a half day.');
  }
  if (input.fullDayMinutes > span - input.breakMinutes) {
    return fail('A full day cannot be longer than the shift without its break.');
  }
  if (input.overtimeAfterMinutes != null && input.overtimeAfterMinutes < input.fullDayMinutes) {
    return fail('Overtime can only start after a full day.');
  }
  return { crossesMidnight, error: null };
}

/** ISO weekday (1 = Monday ... 7 = Sunday) of an AD day 'YYYY-MM-DD'. */
export function isoWeekdayOf(day: string): number {
  const d = new Date(`${day}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Adds `n` days (n may be negative) to an AD day. */
export function addDays(day: string, n: number): string {
  const t = new Date(`${day}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/** Every AD day from `from` to `to`, both included, ascending; [] when to < from. */
export function daysFrom(from: string, to: string): string[] {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
}

/** Sorted unique weekdays. */
export function normalizeWeekdays(weekdays: readonly number[]): number[] {
  return [...new Set(weekdays)].sort((a, b) => a - b);
}
