import { ErrorBodySchema } from '@bos/contracts';

import { isIdempotencyInProgress } from '@/components/p2/quote-builder/failure';
import { ApiError } from '@/lib/api';

export type PayrollRunOp = 'load' | 'prepare';

export interface PayrollRunFailure {
  message: string;
  reload: boolean;
  definite: boolean;
  status: number;
}

const DID_NOT_RESPOND = 'The platform did not respond. Nothing was lost; try again in a moment.';

const WORDS: Readonly<Record<string, string>> = {
  payroll_register_not_locked: 'People has not locked the payroll inputs of this month yet.',
  payroll_run_exists: 'A run for this month already exists.',
  register_consumed: 'The inputs of this month were already used by a locked run.',
  payroll_calculation_running: 'The calculation is still running. Wait a moment.',
  payroll_run_has_blockers: 'Fix the problems of this run first.',
  payroll_run_example_config:
    'Some payroll settings are still examples. Make this a trial run or have them signed off.',
  payroll_run_stale: 'Settings or inputs changed. Calculate again.',
  payroll_run_paid: 'A payslip of this run is already paid.',
};

function fieldsOf(err: ApiError): {
  code?: string | undefined;
  message?: string | undefined;
  reason?: string | undefined;
} {
  const parsed = ErrorBodySchema.safeParse(err.body);
  if (!parsed.success) return {};
  const error = parsed.data.error as { code?: string; message?: string; reason?: string };
  return { code: error.code, message: error.message, reason: error.reason };
}

/** Turns anything a payroll run action or page caught into words, a reload flag and the key rule. */
export function payrollRunFailure(err: unknown, op: PayrollRunOp): PayrollRunFailure {
  if (!(err instanceof ApiError)) {
    return { message: DID_NOT_RESPOND, reload: false, definite: false, status: 0 };
  }
  const { status } = err;
  const { code, message, reason } = fieldsOf(err);
  const base = { reload: false, status };

  if (status === 409 && isIdempotencyInProgress(err)) {
    return {
      ...base,
      message: 'The first attempt is still being processed. Wait a moment, then try again.',
      definite: false,
    };
  }
  const definite = status >= 400 && status < 500 && status !== 408 && status !== 429;
  if (status === 401) {
    return { ...base, message: 'Your session ended. Sign in again to continue.', definite };
  }
  if (status === 403) {
    if (reason === 'separation_of_duties') {
      return { ...base, message: 'You cannot approve a run you prepared.', definite };
    }
    return {
      ...base,
      message:
        op === 'load'
          ? 'Your roles do not include payroll runs.'
          : 'Your roles do not include preparing payroll runs.',
      definite,
    };
  }
  if (status === 404) {
    return {
      ...base,
      message: message !== undefined && message !== '' ? message : 'We could not find that record.',
      definite,
    };
  }
  if (status === 409) {
    if (code !== undefined && WORDS[code] !== undefined) {
      return { ...base, message: WORDS[code], definite };
    }
    if (code === 'conflict') {
      return {
        ...base,
        message: 'This payroll run changed since you opened it. Reload and try again.',
        reload: true,
        definite,
      };
    }
    if (code === 'invalid_transition' || code === 'not_found') {
      return {
        ...base,
        message:
          message !== undefined && message !== ''
            ? message
            : 'This payroll run cannot do that now.',
        definite,
      };
    }
    return {
      ...base,
      message: 'This payroll run changed since you opened it. Reload and try again.',
      reload: true,
      definite,
    };
  }
  if (status === 422) {
    if (code === 'NO_ELIGIBLE_APPROVER') {
      return {
        ...base,
        message: 'Nobody can approve this run. Ask an administrator.',
        definite,
      };
    }
    return {
      ...base,
      message:
        message !== undefined && message !== ''
          ? message
          : 'The platform could not accept this as it stands.',
      definite,
    };
  }
  if (status === 400) {
    return {
      ...base,
      message:
        message !== undefined && message !== ''
          ? message
          : 'The platform did not accept this request. Check what you entered and try again.',
      definite,
    };
  }
  return { ...base, message: DID_NOT_RESPOND, definite: false };
}
