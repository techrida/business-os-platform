import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['operations_officer'] };
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const api = vi.hoisted(() => ({
  createLeaveRequest: vi.fn(),
  submitLeaveRequest: vi.fn(),
  cancelLeaveRequest: vi.fn(),
  askToCancelLeaveRequest: vi.fn(),
  decideLeaveCancel: vi.fn(),
  markLeaveEvidenceSeen: vi.fn(),
  previewLeaveRequest: vi.fn(),
  updateLeaveRequest: vi.fn(),
}));
vi.mock('@/lib/api-leave', () => api);

const { saveLeaveDraftAction, submitLeaveAction, cancelLeaveAction, askToCancelLeaveAction } =
  await import('./actions');
const request = { id: '11111111-1111-4111-8111-111111111111' };
const validInput = {
  leaveTypeId: request.id,
  startDate: '2026-12-14',
  endDate: '2026-12-15',
  startPart: 'full' as const,
  endPart: 'full' as const,
};
const apiError = (code: string, message = code) => ({
  body: { error: { code, message, correlationId: 'c1' } },
});

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
});

describe('leave actions map API codes to plain sentences (PA1)', () => {
  it.each([
    ['leave_overlap', 'These dates overlap another leave request for the same person.'],
    [
      'NO_ELIGIBLE_APPROVER',
      'Nobody can approve this leave request yet. Ask an administrator to check the approvers.',
    ],
    ['leave_cancel_needs_request', 'This leave has started. Ask HR to cancel it.'],
    ['no_employee_record', 'You need an employee record to request leave. Ask HR.'],
  ])('%s', async (code, sentence) => {
    api.createLeaveRequest.mockRejectedValue(apiError(code, 'server wording'));
    api.submitLeaveRequest.mockRejectedValue(apiError(code, 'server wording'));
    api.cancelLeaveRequest.mockRejectedValue(apiError(code, 'server wording'));
    api.askToCancelLeaveRequest.mockRejectedValue(apiError(code, 'server wording'));
    const results = await Promise.all([
      saveLeaveDraftAction({ id: null, expectedVersion: null, request: validInput }),
      submitLeaveAction({ id: request.id, expectedVersion: 1, key: 'k1' }),
      cancelLeaveAction({ id: request.id, expectedVersion: 1 }),
      askToCancelLeaveAction({ id: request.id, expectedVersion: 1, reason: 'back early' }),
    ]);
    expect(results.some((result) => !result.ok && result.message === sentence)).toBe(true);
  });
});
