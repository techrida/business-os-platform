import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import { daysFrom } from '../shifts/shifts.rules';
import { ATTENDANCE_DAYS_MAX_RANGE_DAYS } from '@bos/contracts';

export const ATTENDANCE_CALC_BATCH = 500;
export const ATTENDANCE_CALC_MAX_BATCHES = 10;
/** Days back the first run fills, and the window of a calendar change (same as SHIFTS_RECALC_LOOKBACK_DAYS of H19). */
export const ATTENDANCE_FIRST_RUN_DAYS = 62;
/** Recent days the job keeps recomputing so a missing check-out becomes an exception after the shift ends. */
export const ATTENDANCE_SETTLE_DAYS = 2;
export const ATTENDANCE_SETTLE_EVERY_MINUTES = 60;

export function assertDaysRange(from: string, to: string): void {
  if (from > to) throw badRequest('The start date must be on or before the end date');
  if (daysFrom(from, to).length > ATTENDANCE_DAYS_MAX_RANGE_DAYS)
    throw badRequest('Choose a range of 62 days or fewer');
}

export function employeeOfPunch(
  punch: { deviceId: string; deviceUserId: string; day: string },
  mappings: readonly {
    deviceId: string | null;
    deviceUserId: string;
    employeeId: string;
    effectiveFrom: string;
    effectiveTo: string | null;
  }[],
): string | null {
  const inForce = (m: (typeof mappings)[number]) =>
    m.deviceUserId === punch.deviceUserId &&
    m.effectiveFrom <= punch.day &&
    (m.effectiveTo === null || m.effectiveTo >= punch.day);
  return (
    mappings.find((m) => inForce(m) && m.deviceId === punch.deviceId)?.employeeId ??
    mappings.find((m) => inForce(m) && m.deviceId === null)?.employeeId ??
    null
  );
}

export function checkinLabel(row: { workMode: string; locationStatus: string }): string {
  return `Web check-in (${row.workMode}), location ${row.locationStatus === 'captured' ? 'captured' : 'not captured'}`;
}

export const badRequest = (message: string) =>
  new BadRequestException({ code: 'bad_request', message });
export const periodLocked = () =>
  new ConflictException({
    code: 'period_locked',
    message: 'Part of this range is in a locked attendance period. Reopen the period first.',
  });
export const dayNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Attendance day not found' });
