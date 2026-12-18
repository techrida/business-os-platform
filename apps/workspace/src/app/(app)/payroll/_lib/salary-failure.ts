import { nonEmpty, payrollApiFailure, type PayrollApiFailure } from './payroll-api-failure';

export type SalaryOp = 'load' | 'save' | 'change';
export type SalaryFailure = PayrollApiFailure;

const STALE: Record<SalaryOp, string> = {
  load: 'This salary record changed since you opened it. Reload and try again.',
  save: 'This salary structure changed since you opened it. Reload and try again.',
  change: 'This salary record changed since you opened it. Reload and try again.',
};

/** Turns anything a salary action or page caught into words, a reload flag and the key rule. */
export function salaryFailure(err: unknown, op: SalaryOp): SalaryFailure {
  return payrollApiFailure(err, {
    noPermission: 'Your roles do not include salaries.',
    stale: STALE[op],
    conflict: (code, message) => {
      if (code === 'salary_change_pending') {
        return {
          message: 'A change is already waiting for approval. Reload the page.',
          reload: true,
        };
      }
      if (code === 'salary_effective_in_locked_run') {
        return { message: 'A locked payroll run already covers that day. Choose a later day.' };
      }
      if (code === 'conflict') {
        return {
          message: 'Someone changed this structure. Reload the page and try again.',
          reload: true,
        };
      }
      if (code === 'salary_structure_name_taken') {
        return {
          message: nonEmpty(message, 'Another salary structure is already called that name'),
        };
      }
      if (code === 'invalid_transition') {
        return { message: nonEmpty(message, 'This salary cannot change') };
      }
      if (code === 'not_found') {
        return { message: nonEmpty(message, 'The salary change was not found') };
      }
      return undefined;
    },
    unprocessable: (code, message) => {
      if (code === 'salary_amounts_invalid') {
        return nonEmpty(message, 'The salary amounts are not valid');
      }
      if (code === 'NO_ELIGIBLE_APPROVER') {
        return 'Nobody else may approve this change. Ask the Founder who should approve salary changes.';
      }
      return undefined;
    },
  });
}
