'use server';

import { ErrorBodySchema } from '@bos/contracts';

import { isIdempotencyInProgress } from '@/components/p2/quote-builder/failure';
import { ApiError } from '@/lib/api';
import { publishPayslips, unpublishPayslips } from '@/lib/api-payslips';

import { runPayrollAction } from '../../_lib/run-action';
import { parsePublishForm, parseUnpublishForm } from './payslip-forms';
import type { PayrollRunFormState } from './state';

const NO_PUBLISH = 'Your roles do not include publishing payslips.';
const DID_NOT_RESPOND = 'The platform did not respond. Nothing was lost; try again in a moment.';

const WORDS: Readonly<Record<string, string>> = {
  payroll_run_not_locked: 'Only a locked run can be published.',
  payroll_run_trial: 'This is a trial run. Its payslips cannot be published.',
};

interface PayslipFailure {
  message: string;
  reload: boolean;
  definite: boolean;
  status: number;
}

function fieldsOf(err: ApiError): {
  code?: string | undefined;
  message?: string | undefined;
  reason?: string | undefined;
} {
  const parsed = ErrorBodySchema.safeParse(err.body);
  if (!parsed.success) return {};
  const error = parsed.data.error as {
    code?: string;
    message?: string;
    reason?: string;
  };
  return { code: error.code, message: error.message, reason: error.reason };
}

function payslipFailure(err: unknown): PayslipFailure {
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
      return {
        ...base,
        message: 'You prepared this run, so someone else must publish its payslips.',
        definite,
      };
    }
    return { ...base, message: NO_PUBLISH, definite };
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
        message: 'This run changed since you opened it. Reload and try again.',
        reload: true,
        definite,
      };
    }
    if (code === 'invalid_transition') {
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
      message: 'This run changed since you opened it. Reload and try again.',
      reload: true,
      definite,
    };
  }
  if (status === 422) {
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
