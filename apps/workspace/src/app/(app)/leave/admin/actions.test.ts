import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  createLeaveAdjustment: vi.fn(),
  runLeaveAccrual: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api-leave', () => ({
  createLeaveAdjustment: mocks.createLeaveAdjustment,
  runLeaveAccrual: mocks.runLeaveAccrual,
}));

const { adjustBalanceAction, runAccrualAction } = await import('./actions');
const { IDLE } = await import('../../settings/action-state');

const E1 = '00000000-0000-4000-8000-0000000000e1';
const T1 = '00000000-0000-4000-8000-0000000000a1';
const Y1 = '00000000-0000-4000-8000-0000000000c1';
const KEY = '22222222-2222-4222-8222-222222222222';

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
});

describe('leave balance actions', () => {
  it('adjust sends the key; accrual splits the period', async () => {
    mocks.createLeaveAdjustment.mockResolvedValue({ id: KEY });
    const adjusted = await adjustBalanceAction(
      IDLE,
      form({
        idempotencyKey: KEY,
        employeeId: E1,
        leaveTypeId: T1,
        leaveYearId: Y1,
        entryKind: 'opening',
        direction: 'add',
        days: '5',
        effectiveDate: '2026-12-01',
        note: 'Carried from paper records',
      }),
    );
    expect(adjusted).toEqual({ status: 'ok', message: 'Balance adjusted.' });
    expect(mocks.createLeaveAdjustment).toHaveBeenCalledWith(
      session,
      {
        employeeId: E1,
        leaveTypeId: T1,
        leaveYearId: Y1,
        entryKind: 'opening',
        days: '5',
        effectiveDate: '2026-12-01',
        note: 'Carried from paper records',
      },
      KEY,
    );
    expect(cache.revalidatePath).toHaveBeenCalledWith('/leave/admin');
    expect(cache.revalidatePath).toHaveBeenCalledWith(`/leave/admin/${E1}`);

    // DecimalInput takes no minus sign, so Remove sends the days negative.
    await adjustBalanceAction(
      IDLE,
      form({
        idempotencyKey: KEY,
        employeeId: E1,
        leaveTypeId: T1,
        leaveYearId: Y1,
        entryKind: 'adjustment',
        direction: 'remove',
        days: '2',
        effectiveDate: '2026-12-01',
        note: 'Paper record was wrong',
      }),
    );
    expect(mocks.createLeaveAdjustment.mock.calls[1]?.[1]).toMatchObject({ days: '-2' });
    cache.revalidatePath.mockClear();

    mocks.runLeaveAccrual.mockResolvedValue({ employeesCount: 3 });
    const ran = await runAccrualAction(IDLE, form({ period: '2026-10-18..2026-11-16' }));
    expect(ran).toEqual({ status: 'ok', message: 'Accrual done: 3 people credited.' });
    expect(mocks.runLeaveAccrual).toHaveBeenCalledWith(session, {
      periodStart: '2026-10-18',
      periodEnd: '2026-11-16',
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith('/leave/admin/accrual-runs');
    expect(cache.revalidatePath).toHaveBeenCalledWith('/leave/admin');
  });
});
