// Payroll-input register: the pure inputs and outputs (P7 H23, names/people/api.md section 16).
export type RegisterLineUnit = 'days' | 'minutes' | 'npr';

/** The fields of LockedRegisterLine (names/people/api.md section 14) without `id`. */
export interface RegisterLine {
  employeeId: string;
  kind: string;
  unit: RegisterLineUnit;
  quantity: string | null;
  amountNpr: string | null;
  sourceType: string;
  sourceId: string | null;
  note: string | null;
}

export interface RegisterException {
  employeeId: string | null;
  code: string;
  severity: 'blocker' | 'warning';
  detail: string;
}

/** The fields of H20's AttendanceDayRow the register reads (structurally the same type). */
export interface RegisterDayRow {
  employeeId: string;
  workDate: string;
  dayKind: 'workday' | 'weekend' | 'holiday';
  status: 'present' | 'half_day' | 'absent' | 'on_leave' | 'holiday' | 'weekend' | 'incomplete';
  workedMinutes: number;
  lateMinutes: number;
  overtimeMinutes: number;
  exceptionCodes: readonly string[];
}

/** The fields of H12's ApprovedLeaveDay the register reads. */
export interface RegisterLeaveDay {
  employeeId: string;
  date: string;
  part: 'full' | 'first_half' | 'second_half';
  paid: boolean;
}

export interface RegisterBuildInput {
  period: { id: string; start: string; end: string };
  employees: { id: string; joinDate: string | null; exitDate: string | null }[];
  days: RegisterDayRow[];
  leaveDays: RegisterLeaveDay[];
  pendingLeave: { employeeId: string; count: number }[];
  pendingCorrections: { employeeId: string; count: number }[];
  recoveries: { handoffId: string; employeeId: string; amountNpr: string }[];
  manualInputs: {
    id: string;
    employeeId: string;
    kind: 'deduction' | 'addition';
    amountNpr: string;
  }[];
  adjustments: {
    correctionId: string;
    employeeId: string;
    unit: 'days' | 'minutes';
    quantity: string;
  }[];
  unmappedPunches: number;
  unpublishedBsYears: number[];
  overdueAdvances: { employeeId: string; advanceId: string }[];
}

/** One earlier-period correction, as the API reads it, for priorPeriodDayDelta. */
export interface AdjustmentInput {
  kind: 'missed_punch' | 'wrong_time' | 'remote_work' | 'on_duty';
  /** Minutes worked by the requested in and out times, minus the shift break; null when a time is missing. */
  requestedWorkedMinutes: number | null;
  /** The shift of that day; null when none applied. */
  shift: { fullDayMinutes: number; halfDayMinutes: number } | null;
  /** The status the locked day had; null when no day row exists. */
  before:
    'present' | 'half_day' | 'absent' | 'on_leave' | 'holiday' | 'weekend' | 'incomplete' | null;
}
