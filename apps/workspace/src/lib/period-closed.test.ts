import { describe, expect, it, vi } from 'vitest';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

import { billFailure } from '@/app/(app)/payables/_lib/failure';
import { describePaymentFailure } from '@/app/(app)/payments/_lib/failure';

import { ApiError } from './api';
import { describeBillingFailure } from './api-billing';
import { failureOf } from './api-kernel';
import { periodClosedMessage } from './period-closed';

describe('periodClosedMessage', () => {
  const closed = new ApiError(409, 'closed', {
    error: {
      code: 'PERIOD_CLOSED',
      message: 'x',
      correlationId: 'corr-1',
      details: { periodName: 'Shrawan 2082', accountingDate: '2025-07-20' },
    },
  });

  it('words a PERIOD_CLOSED answer and ignores other errors', () => {
    expect(periodClosedMessage(closed)).toBe(
      'Shrawan 2082 is closed. Use a date in an open period.',
    );

    const conflict = new ApiError(409, 'conflict', {
      error: { code: 'conflict', message: 'stale', correlationId: 'corr-2' },
    });
    expect(periodClosedMessage(conflict)).toBeNull();

    const server = new ApiError(500, 'error', {
      error: { code: 'internal', message: 'boom', correlationId: 'corr-3' },
    });
    expect(periodClosedMessage(server)).toBeNull();
  });

  it('routes PERIOD_CLOSED through kernel, billing, payment, and bill failure worders without reload', () => {
    const expected = 'Shrawan 2082 is closed. Use a date in an open period.';
    expect(failureOf(closed)).toEqual({
      message: expected,
      reload: false,
      definite: true,
      status: 409,
    });
    expect(describeBillingFailure(closed)).toEqual({
      kind: 'period_mismatch',
      message: expected,
      reload: false,
      definite: true,
    });
    expect(describePaymentFailure(closed)).toEqual({
      kind: 'stale',
      message: expected,
      reload: false,
      definite: true,
      status: 409,
    });
    expect(billFailure(closed, 'submit')).toEqual({
      message: expected,
      reload: false,
      definite: true,
      status: 409,
    });
  });
});
