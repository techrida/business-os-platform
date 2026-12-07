import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const api = vi.hoisted(() => ({
  createPerformanceCycle: vi.fn(),
  updatePerformanceCycle: vi.fn(),
  putCycleParticipants: vi.fn(),
  movePerformanceCycle: vi.fn(),
}));
vi.mock('@/lib/api-performance', () => api);
const employees = vi.hoisted(() => ({ listEmployees: vi.fn() }));
vi.mock('@/lib/api-employees', () => employees);

const { addParticipantAction, moveCycleAction } = await import('./actions');

const CYCLE = '00000000-0000-4000-8000-0000000000c1';

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
});

describe('review cycle actions', () => {
  it('PA2 participant and move actions call the API with the version', async () => {
    api.putCycleParticipants.mockResolvedValue({});
    await expect(
      addParticipantAction(
        form({ id: CYCLE, expectedVersion: '4', current: 'e1,e2', employeeId: 'e3' }),
      ),
    ).rejects.toThrow(`REDIRECT:/performance/cycles/${CYCLE}`);
    expect(bff.requireStaffSession).toHaveBeenCalledWith('/performance/cycles');
    expect(api.putCycleParticipants).toHaveBeenCalledWith(session, CYCLE, {
      expectedVersion: 4,
      employeeIds: ['e1', 'e2', 'e3'],
    });

    api.movePerformanceCycle.mockResolvedValue({});
    await expect(
      moveCycleAction(form({ id: CYCLE, expectedVersion: '5', move: 'open' })),
    ).rejects.toThrow(`REDIRECT:/performance/cycles/${CYCLE}`);
    expect(api.movePerformanceCycle).toHaveBeenCalledWith(session, CYCLE, 'open', 5);
    expect(cache.revalidatePath).toHaveBeenCalledWith('/performance/cycles');

    api.movePerformanceCycle.mockClear();
    await expect(
      moveCycleAction(form({ id: CYCLE, expectedVersion: '5', move: 'explode' })),
    ).rejects.toThrow(`REDIRECT:/performance/cycles/${CYCLE}`);
    expect(api.movePerformanceCycle).not.toHaveBeenCalled();
  });
});
