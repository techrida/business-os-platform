import type { DayPart } from '../calendar/types.js';

export interface ShiftInput {
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  breakMinutes: number;
  graceInMinutes: number;
  graceOutMinutes: number;
  fullDayMinutes: number;
  halfDayMinutes: number;
  overtimeAfterMinutes: number | null;
}

export interface DayPunch {
  at: string;
  direction: 'in' | 'out' | null;
  source: 'device_punch' | 'web_checkin' | 'correction';
  id: string;
}

export interface DayCalcInput {
  workDate: string;
  dayKind: 'workday' | 'half_day' | 'weekend' | 'holiday';
  shift: ShiftInput | null;
  punches: DayPunch[];
  leave: { requestId: string; part: DayPart } | null;
  calendarPublished: boolean;
  photoMissing: boolean;
  now: string;
}

export interface DayCalcResult {
  dayKind: 'workday' | 'weekend' | 'holiday';
  status: 'present' | 'half_day' | 'absent' | 'on_leave' | 'holiday' | 'weekend' | 'incomplete';
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  lateMinutes: number;
  earlyMinutes: number;
  overtimeMinutes: number;
  exceptionCodes: string[];
}
