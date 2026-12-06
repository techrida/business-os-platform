import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  createLeaveType: vi.fn(),
  updateLeaveType: vi.fn(),
  addLeavePolicy: vi.fn(),
  confirmLeavePolicy: vi.fn(),
  activateLeaveType: vi.fn(),
  retireLeaveType: vi.fn(),
  createLeaveYear: vi.fn(),
  closeLeaveYear: vi.fn(),
}));
vi.mock('@/lib/api-leave', () => api);
vi.mock('@/lib/api-admin', () => ({ putSetting: vi.fn() }));

const { activateLeaveTypeAction, addRuleAction, createLeaveTypeAction } =
  await import('./actions');
const { IDLE } = await import('../../action-state');
const { KEY_TAKEN } = await import('@/components/people/labels/leave');

const TYPE = '11111111-1111-4111-8111-111111111111';

const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    for (const v of Array.isArray(value) ? value : [value]) data.append(key, v);
  }
  return data;
};
const refusal = (status: number, code: string, message: string) =>
  new ApiError(status, `failed with ${status}`, { error: { code, message, correlationId: 'c1' } });
const ruleForm = (over: Record<string, string | string[]> = {}) =>
  form({
    id: TYPE,
    expectedVersion: '2',
    effectiveFrom: '2026-01-01',
    effectiveTo: '',
    accrualMethod: 'monthly',
    accrualDays: '1.5',
    maxBalanceDays: '',
    carryForwardCapDays: '',
    carryForwardExpiryMonths: '',
    employmentTypes: 'permanent',
    minServiceDays: '',
    allowHalfDay: 'on',
    negativeLimitDays: '',
    evidenceAfterDays: '',
    maxConsecutiveDays: '',
    ...over,
  });

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

describe('leave type actions', () => {
  it('a rule form becomes a policy body; empty numbers are null; no ticks means everyone', async () => {
    api.addLeavePolicy.mockResolvedValue({ id: TYPE });
    const state = await addRuleAction(IDLE, ruleForm());
    expect(state.status).toBe('ok');
    expect(guard.requireSection).toHaveBeenCalledWith('people.leave-types');
    expect(api.addLeavePolicy).toHaveBeenCalledWith(session, TYPE, {
      expectedVersion: 2,
      policy: {
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        accrualMethod: 'monthly',
        accrualDays: '1.5',
        maxBalanceDays: null,
        carryForwardCapDays: null,
        carryForwardExpiryMonths: null,
        eligibility: { employmentTypes: ['permanent'] },
        evidenceAfterDays: null,
        maxConsecutiveDays: null,
        allowHalfDay: true,
        allowNegative: false,
        negativeLimitDays: null,
        countNonWorkingDays: false,
        payrollImpact: 'none',
      },
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith('/settings/people/leave-types');
    expect(cache.revalidatePath).toHaveBeenCalledWith(`/settings/people/leave-types/${TYPE}`);
  });

  it('refusals map to plain messages', async () => {
    api.createLeaveType.mockRejectedValue(
      refusal(409, 'leave_type_key_taken', 'A leave type already has this key.'),
    );
    const taken = await createLeaveTypeAction(
      IDLE,
      form({ key: 'annual', name: 'Annual leave', paid: 'on' }),
    );
    expect(taken.status).toBe('error');
    expect(taken.fieldErrors?.key).toBe(KEY_TAKEN);

    api.activateLeaveType.mockRejectedValue(
      refusal(409, 'leave_policy_missing', 'Add a rule in force today.'),
    );
    const missing = await activateLeaveTypeAction(TYPE, 3);
    expect(missing).toMatchObject({
      status: 'error',
      message:
        'Add a rule in force today, with the days it earns, before activating this leave type.',
    });

    api.addLeavePolicy.mockRejectedValue(
      refusal(409, 'assignment_overlap', 'This rule overlaps another rule of the same leave type.'),
    );
    const overlap = await addRuleAction(IDLE, ruleForm());
    expect(overlap).toMatchObject({
      status: 'error',
      message:
        'This rule overlaps another rule. End the other rule first or start this one later.',
    });
  });
});
