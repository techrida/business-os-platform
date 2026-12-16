import { describe, expect, it } from 'vitest';

import {
  AttendanceCorrectionDtoSchema,
  AttendanceCorrectionInputSchema,
  AttendanceCorrectionSnapshotSchema,
  AttendancePeriodDtoSchema,
  ListAttendanceCorrectionsQuerySchema,
  PeriodReopenRequestBodySchema,
} from './attendance-periods.js';

const id = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';

const correction = {
  id,
  number: 'ATC-2082-00001',
  employeeId: id,
  workDate: '2026-11-02',
  kind: 'missed_punch',
  requestedIn: '2026-11-02T09:15:00+05:45',
  requestedOut: null,
  reason: 'Forgot to punch in',
  status: 'submitted',
  approvalRequestId: id,
  lockedPeriod: false,
  appliedAt: null,
  filedBy: userId,
  submittedAt: '2026-11-02T10:00:00.000Z',
  decidedAt: null,
  version: 1,
  createdAt: '2026-11-02T10:00:00.000Z',
  updatedAt: '2026-11-02T10:00:00.000Z',
  employee: { id, employeeNo: 'E-001', displayName: 'Anita Break', userId },
  evidenceDocumentIds: [],
};

const period = {
  id,
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  bsYear: 2082,
  bsMonth: 8,
  status: 'locked',
  lockCount: 1,
  lockedBy: userId,
  lockedAt: '2026-12-01T06:00:00.000Z',
  reopenRequestId: null,
  version: 2,
  createdAt: '2026-11-01T06:00:00.000Z',
  updatedAt: '2026-12-01T06:00:00.000Z',
  label: 'Mangsir 2082',
  queuedDays: 0,
  registerStatus: null,
  lockedByName: null,
};

describe('attendance period contracts', () => {
  it('C1 correction and period contracts parse and refuse', () => {
    expect(AttendanceCorrectionDtoSchema.parse(correction)).toEqual(correction);
    expect(AttendancePeriodDtoSchema.parse(period)).toEqual(period);
    expect(
      AttendanceCorrectionInputSchema.safeParse({
        workDate: '2026-11-02',
        kind: 'missed_punch',
        requestedIn: '2026-11-02T09:15:00+05:45',
        reason: '',
      }).success,
    ).toBe(false);
    expect(
      PeriodReopenRequestBodySchema.safeParse({
        expectedVersion: 2,
        scope: 'all',
        reason: 'Wrong import',
      }).success,
    ).toBe(false);
    expect(
      AttendanceCorrectionSnapshotSchema.safeParse({
        employeeName: 'Anita Break',
        workDate: '2026-11-02',
        kind: 'missed_punch',
        requestedIn: '2026-11-02T09:15:00+05:45',
        requestedOut: null,
        reason: 'extra',
      }).success,
    ).toBe(false);
    expect(ListAttendanceCorrectionsQuerySchema.parse({ status: 'approved' })).toMatchObject({
      status: ['approved'],
      limit: 50,
      offset: 0,
    });
  });
});
