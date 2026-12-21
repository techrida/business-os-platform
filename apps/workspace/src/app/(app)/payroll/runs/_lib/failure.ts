import {
  nonEmpty,
  payrollApiFailure,
  type PayrollApiFailure,
} from '../../_lib/payroll-api-failure';

export type PayrollRunOp = 'load' | 'prepare';
export type PayrollRunFailure = PayrollApiFailure;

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

/** Turns anything a payroll run action or page caught into words, a reload flag and the key rule. */
export function payrollRunFailure(err: unknown, op: PayrollRunOp): PayrollRunFailure {
  return payrollApiFailure(err, {
    noPermission:
      op === 'load'
        ? 'Your roles do not include payroll runs.'
        : 'Your roles do not include preparing payroll runs.',
    sodMessage: 'You cannot approve a run you prepared.',
    stale: 'This payroll run changed since you opened it. Reload and try again.',
    conflict: (code, message) => {
      if (code !== undefined && WORDS[code] !== undefined) return { message: WORDS[code] };
      if (code === 'invalid_transition' || code === 'not_found') {
        return { message: nonEmpty(message, 'This payroll run cannot do that now.') };
      }
      return undefined;
    },
    unprocessable: (code) => {
      if (code === 'NO_ELIGIBLE_APPROVER') {
        return 'Nobody can approve this run. Ask an administrator.';
      }
      return undefined;
    },
  });
}
