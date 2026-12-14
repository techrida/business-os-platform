import { describe, expect, it } from 'vitest';

import { LeaveApprovalSnapshotSchema, LeaveRequestDtoSchema } from './leave-requests.js';

const id = '00000000-0000-4000-8000-000000000001';
const request = {
  id,
  number: 'LV-2026-00001',
  employee: { id, employeeNo: 'E-001', displayName: 'Anita Break', userId: id },
  startDate: '2026-12-14',
  endDate: '2026-12-15',
  startPart: 'full',
  endPart: 'full',
  daysCounted: '2.00',
  status: 'submitted',
  paid: true,
  approvalRequestId: id,
  filedBy: id,
  submittedAt: '2026-12-07T06:00:00.000Z',
  decidedAt: null,
  cancelReason: null,
  version: 1,
  updatedAt: '2026-12-07T06:00:00.000Z',
  calendarSnapshot: null,
  conflicts: [],
  leaveTypeId: id,
  leaveTypeName: 'Annual leave',
  reason: null,
  evidenceDocumentIds: [],
  evidenceSeenAt: null,
  evidenceRequired: false,
  evidenceUploadAllowed: false,
};

describe('leave request contracts', () => {
  it('a leave DTO parses with and without the gated keys; the snapshot refuses a type', () => {
    expect(LeaveRequestDtoSchema.parse(request)).toEqual(request);
    const {
      leaveTypeId,
      leaveTypeName,
      reason,
      evidenceDocumentIds,
      evidenceSeenAt,
      evidenceRequired,
      evidenceUploadAllowed,
      ...masked
    } = request;
    expect(LeaveRequestDtoSchema.parse(masked)).toEqual(masked);
    expect(
      LeaveApprovalSnapshotSchema.safeParse({
        employeeName: 'Anita Break',
        startDate: '2026-12-14',
        endDate: '2026-12-15',
        days: '2.00',
        paid: true,
        leaveTypeName: 'Annual leave',
      }).success,
    ).toBe(false);
  });
});
