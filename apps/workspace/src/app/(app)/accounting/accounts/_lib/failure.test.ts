import { expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { glFailure } from './failure';

vi.mock('server-only', () => ({}));

it('explains the requester-only withdrawal refusal', () => {
  const err = new ApiError(403, 'refused', {
    error: {
      code: 'forbidden',
      message: 'refused',
      correlationId: 'corr-0001',
      reason: 'not_requester',
    },
  });
  expect(glFailure(err, 'withdraw').message).toBe(
    'Only the person who asked for this change can withdraw it.',
  );
});
