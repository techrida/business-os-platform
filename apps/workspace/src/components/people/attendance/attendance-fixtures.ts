import type { AttendanceCorrectionDto, AttendancePeriodDto } from '@bos/contracts';

const DEFAULT_ID = '00000000-0000-4000-8000-0000000000c1';
const DEFAULT_EMPLOYEE_ID = '00000000-0000-4000-8000-0000000000e1';
const DEFAULT_USER_ID = '00000000-0000-4000-8000-0000000000a1';
const DEFAULT_AT = '2026-11-02T04:00:00.000Z';

export function makeCorrection(
  over: Partial<AttendanceCorrectionDto> = {},
): AttendanceCorrectionDto {
  return {
    id: DEFAULT_ID,
    number: 'ATC-2083/84-00001',
    employeeId: DEFAULT_EMPLOYEE_ID,
    workDate: '2026-11-02',
    kind: 'missed_punch',
    requestedIn: '2026-11-02T03:30:00.000Z',
    requestedOut: null,
    reason: 'Forgot to punch in',
    status: 'manager_approved',
    approvalRequestId: null,
    lockedPeriod: false,
    appliedAt: null,
    filedBy: DEFAULT_USER_ID,
    submittedAt: null,
    decidedAt: null,
    version: 1,
    createdAt: DEFAULT_AT,
    updatedAt: DEFAULT_AT,
    employee: {
      id: DEFAULT_EMPLOYEE_ID,
      employeeNo: 'EMP-0001',
      displayName: 'Anita Break',
      userId: DEFAULT_USER_ID,
    },
    evidenceDocumentIds: [],
    ...over,
  };
}

export function makePeriod(over: Partial<AttendancePeriodDto> = {}): AttendancePeriodDto {
  return {
    id: DEFAULT_ID,
    periodStart: '2026-10-18',
    periodEnd: '2026-11-16',
    bsYear: 2083,
    bsMonth: 7,
    status: 'open',
    lockCount: 0,
    lockedBy: null,
    lockedAt: null,
    reopenRequestId: null,
    version: 1,
    createdAt: DEFAULT_AT,
    updatedAt: DEFAULT_AT,
    label: 'Kartik 2083',
    queuedDays: 0,
    registerStatus: null,
    lockedByName: null,
    ...over,
  };
}
