import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { ApiError } from '@/lib/api';

import { payrollRunFailure } from './failure';

describe('payrollRunFailure', () => {
  it('BUG-A9 maps 422 NO_ELIGIBLE_APPROVER to the friendly approver message', () => {
    const err = new ApiError(422, 'Unprocessable Entity', {
      error: {
        code: 'NO_ELIGIBLE_APPROVER',
        message: 'This run cannot be sent for approval: nobody can approve it',
        correlationId: 'corr-1',
      },
    });
    expect(payrollRunFailure(err, 'prepare')).toEqual({
      message: 'Nobody can approve this run. Ask an administrator.',
      reload: false,
      definite: true,
      status: 422,
    });
  });

  it('keeps 409 payroll_run_paid mapped to its friendly message', () => {
    const err = new ApiError(409, 'Conflict', {
      error: { code: 'payroll_run_paid', message: 'raw server text', correlationId: 'corr-2' },
    });
    expect(payrollRunFailure(err, 'prepare')).toEqual({
      message: 'A payslip of this run is already paid.',
      reload: false,
      definite: true,
      status: 409,
    });
  });
});
