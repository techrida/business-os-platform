import {
  failureWith,
  type ProcFailure,
} from '../../../../../procurement/orders/_lib/failure-core';

const MOVED = { message: 'This run changed. Reload the page.', reload: true };

const CONFLICTS: Record<string, string> = {
  payroll_run_not_locked: 'This run is not locked yet.',
  payroll_run_trial: 'A trial run cannot be paid.',
  payroll_payouts_exist: 'Every payslip of this run already has a payment.',
  EMPLOYEE_BANK_ACCOUNT_MISSING: 'Some employees have no bank account. Add one on their record first.',
  PAYOUT_ACCOUNT_CURRENCY: 'Salaries are paid in NPR. Choose an NPR account.',
  PAYOUT_PROOF_INVALID: 'The file was not accepted. Upload it again.',
};

const UNPROCESSABLE: Record<string, string> = {
  BANK_ACCOUNT_INVALID: 'Choose an active bank account marked as a payroll account.',
  PAYOUT_PROOF_INVALID: 'The file was not accepted. Upload it again.',
};

export function outputsFailure(err: unknown): ProcFailure {
  return failureWith(err, {
    notFound: 'Something went wrong. Try again.',
    noPermission: 'Your roles do not include salary payments.',
    conflictFallback: 'Something went wrong. Try again.',
    conflict: (code) => {
      if (code === 'invalid_transition' || code === 'conflict') return MOVED;
      const message = code === undefined ? undefined : CONFLICTS[code];
      return message === undefined
        ? { message: 'Something went wrong. Try again.', reload: false }
        : { message, reload: false };
    },
    unprocessable: (code) => {
      if (code !== undefined && UNPROCESSABLE[code] !== undefined) return UNPROCESSABLE[code];
      return 'Something went wrong. Try again.';
    },
  });
}
