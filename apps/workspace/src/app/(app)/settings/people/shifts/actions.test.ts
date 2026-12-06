import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NAME_TAKEN, OVERLAP } from '@/components/people/labels/attendance-shifts';
import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  createShift: vi.fn(),
  updateShift: vi.fn(),
  createShiftAssignment: vi.fn(),
  updateShiftAssignment: vi.fn(),
}));
vi.mock('@/lib/api-attendance-shifts', () => api);

const { createShiftAction, createShiftAssignmentAction, retireShiftAction } = await import(
  './actions'
);
const { IDLE } = await import('../../action-state');

const ID = '11111111-1111-4111-8111-111111111111';
const errorBody = (code: string, message: string) => ({
  error: { code, message, correlationId: 'c1' },
});

const form = (entries: [string, string][]) => {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

describe('shift Server Actions', () => {
  it('PA1 creating a shift posts whole minutes and an empty overtime as null', async () => {
    api.createShift.mockResolvedValue({});
    const state = await createShiftAction(
      IDLE,
      form([
        ['name', 'Day'],
        ['startTime', '09:00'],
        ['endTime', '17:00'],
        ['breakMinutes', '30'],
        ['graceInMinutes', '10'],
        ['graceOutMinutes', '10'],
        ['fullDayMinutes', '450'],
        ['halfDayMinutes', '225'],
        ['overtimeAfterMinutes', ''],
      ]),
    );
    expect(api.createShift).toHaveBeenCalledWith(session, {
      name: 'Day',
      startTime: '09:00',
      endTime: '17:00',
      breakMinutes: 30,
      graceInMinutes: 10,
      graceOutMinutes: 10,
      fullDayMinutes: 450,
      halfDayMinutes: 225,
      overtimeAfterMinutes: null,
    });
    expect(state.status).toBe('ok');
    expect(cache.revalidatePath).toHaveBeenCalledWith('/settings/people/shifts');
  });

  it('PA2 a taken name and an overlap show under their fields', async () => {
    api.createShift.mockRejectedValue(
      new ApiError(409, 'conflict', errorBody('shift_name_taken', NAME_TAKEN)),
    );
    const taken = await createShiftAction(
      IDLE,
      form([
        ['name', 'Day'],
        ['startTime', '09:00'],
        ['endTime', '17:00'],
        ['breakMinutes', '0'],
        ['graceInMinutes', '0'],
        ['graceOutMinutes', '0'],
        ['fullDayMinutes', '480'],
        ['halfDayMinutes', '240'],
        ['overtimeAfterMinutes', ''],
      ]),
    );
    expect(taken.fieldErrors?.name).toBe(NAME_TAKEN);

    api.createShiftAssignment.mockRejectedValue(
      new ApiError(409, 'conflict', errorBody('assignment_overlap', 'overlap')),
    );
    const overlap = await createShiftAssignmentAction(
      IDLE,
      form([
        ['weekdays', '7'],
        ['weekdays', '1'],
        ['employeeId', ''],
        ['shiftId', ID],
        ['effectiveFrom', '2026-12-07'],
        ['effectiveTo', ''],
      ]),
    );
    expect(api.createShiftAssignment).toHaveBeenCalledWith(session, {
      employeeId: null,
      shiftId: ID,
      weekdays: [7, 1],
      effectiveFrom: '2026-12-07',
      effectiveTo: null,
    });
    expect(overlap.fieldErrors?.weekdays).toBe(OVERLAP);
  });

  it('PA3 retiring sends the status and shows a refusal', async () => {
    api.updateShift.mockResolvedValueOnce({});
    await retireShiftAction(ID, 2);
    expect(api.updateShift).toHaveBeenCalledWith(session, ID, {
      expectedVersion: 2,
      shift: { status: 'retired' },
    });

    const message = 'End or move the assignments that use this shift before retiring it.';
    api.updateShift.mockRejectedValueOnce(
      new ApiError(409, 'conflict', errorBody('conflict', message)),
    );
    const refused = await retireShiftAction(ID, 2);
    expect(refused.message).toBe(message);

    api.updateShift.mockClear();
    const bad = await retireShiftAction('x', 1);
    expect(bad.status).toBe('error');
    expect(api.updateShift).not.toHaveBeenCalled();
  });
});
