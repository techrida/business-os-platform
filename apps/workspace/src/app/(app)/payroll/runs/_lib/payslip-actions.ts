'use server';

import { publishPayslips, unpublishPayslips } from '@/lib/api-payslips';

import { nonEmpty, payrollApiFailure } from '../../_lib/payroll-api-failure';
import { runPayrollAction } from '../../_lib/run-action';
import { parsePublishForm, parseUnpublishForm } from './payslip-forms';
import type { PayrollRunFormState } from './state';

const NO_PUBLISH = 'Your roles do not include publishing payslips.';

const WORDS: Readonly<Record<string, string>> = {
  payroll_run_not_locked: 'Only a locked run can be published.',
  payroll_run_trial: 'This is a trial run. Its payslips cannot be published.',
};

function payslipFailure(err: unknown) {
  return payrollApiFailure(err, {
    noPermission: NO_PUBLISH,
    sodMessage: 'You prepared this run, so someone else must publish its payslips.',
    stale: 'This run changed since you opened it. Reload and try again.',
    conflict: (code, message) => {
      if (code !== undefined && WORDS[code] !== undefined) return { message: WORDS[code] };
      if (code === 'invalid_transition') {
        return { message: nonEmpty(message, 'This payroll run cannot do that now.') };
      }
      return undefined;
    },
  });
}

const PAYSLIP_ACTION_BASE = {
  sessionPath: '/payroll/runs',
  permissions: ['payroll.payslip.publish'] as const,
  forbiddenMessage: NO_PUBLISH,
  failure: payslipFailure,
  revalidate: (parsed: { id: string }) => [`/payroll/runs/${parsed.id}`, '/payroll/payslips'],
};

export async function publishPayslipsAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  return runPayrollAction(form, {
    ...PAYSLIP_ACTION_BASE,
    parse: parsePublishForm,
    run: (session, parsed, key) => publishPayslips(session, parsed.id, parsed.body, key),
  });
}

export async function unpublishPayslipsAction(
  _prev: PayrollRunFormState,
  form: FormData,
): Promise<PayrollRunFormState> {
  return runPayrollAction(form, {
    ...PAYSLIP_ACTION_BASE,
    parse: parseUnpublishForm,
    run: (session, parsed, key) => unpublishPayslips(session, parsed.id, parsed.body, key),
  });
}
