import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createPosition: vi.fn(),
  retirePosition: vi.fn(),
  updatePosition: vi.fn(),
  requireSection: vi.fn(() => Promise.resolve({ accessToken: 'test' })),
  revalidatePath: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-employees', () => ({
  createPosition: mocks.createPosition,
  retirePosition: mocks.retirePosition,
  updatePosition: mocks.updatePosition,
}));
vi.mock('../../guard', () => ({ requireSection: mocks.requireSection }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import { ApiError } from '@/lib/api';
import { createPositionAction, retirePositionAction } from './actions';

afterEach(() => vi.clearAllMocks());

describe('position actions', () => {
  it('creates a position and explains why a used position cannot be retired', async () => {
    const create = new FormData();
    create.set('title', 'Engineer');
    create.set('departmentId', '00000000-0000-4000-8000-000000000001');
    create.set('grade', '');
    create.set('idempotencyKey', '00000000-0000-4000-8000-000000000002');
    expect(await createPositionAction({ status: 'idle', message: '' }, create)).toMatchObject({
      status: 'ok',
      message: 'Position added.',
    });
    expect(mocks.createPosition).toHaveBeenCalledWith(
      { accessToken: 'test' },
      { title: 'Engineer', departmentId: '00000000-0000-4000-8000-000000000001', grade: null },
      '00000000-0000-4000-8000-000000000002',
    );

    mocks.retirePosition.mockRejectedValueOnce(
      new ApiError(409, 'conflict', { error: { code: 'position_in_use', message: 'not exposed' } }),
    );
    const retire = new FormData();
    retire.set('positionId', '00000000-0000-4000-8000-000000000003');
    retire.set('expectedVersion', '3');
    expect(await retirePositionAction({ status: 'idle', message: '' }, retire)).toMatchObject({
      status: 'error',
      message: 'This position still has people in it.',
    });
  });
});
