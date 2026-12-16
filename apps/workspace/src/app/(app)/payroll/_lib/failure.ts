import { ErrorBodySchema } from '@bos/contracts';

import { failureWith } from '@/app/(app)/procurement/orders/_lib/failure-core';
import { ApiError } from '@/lib/api';

import type { PayrollFormState } from './state';

const words = {
  notFound: 'Something went wrong. Try again.',
  noPermission: 'Your roles do not include payroll setup.',
  conflict: () => undefined,
  conflictFallback: 'Something went wrong. Try again.',
  unprocessable: () => undefined,
};

export function payrollFailure(error: unknown): PayrollFormState {
  const failure = failureWith(error, words);
  if (!(error instanceof ApiError)) {
    return { status: 'error', message: 'Something went wrong. Try again.', fields: {} };
  }
  if (error.status === 403) {
    return {
      status: 'error',
      message: 'Your roles do not include payroll setup.',
      fields: {},
    };
  }
  const parsed = ErrorBodySchema.safeParse(error.body);
  const detail = parsed.success ? parsed.data.error : undefined;
  const code = detail?.code;
  const details = detail?.details ?? {};
  const apiMessage = detail?.message ?? failure.message;
  const text = (value: string | number | undefined): string =>
    value === undefined ? '' : String(value);

  if (code === 'payroll_component_code_taken') {
    return {
      status: 'error',
      message: failure.message,
      fields: { code: 'Another component already uses this code.' },
    };
  }
  if (code === 'payroll_formula_invalid') {
    const rawPosition = text(details.position);
    const position = Number(rawPosition);
    const detailMessage = text(details.message) || apiMessage;
    const at =
      rawPosition !== '' && Number.isFinite(position)
        ? `At character ${position + 1}: ${detailMessage}`
        : detailMessage;
    const componentCode = text(details.code);
    return {
      status: 'error',
      message: failure.message,
      fields: { formula: componentCode === '' ? at : `${at} (${componentCode})` },
    };
  }
  if (code === 'payroll_table_invalid') {
    const effectiveFrom = text(details.effectiveFrom);
    return {
      status: 'error',
      message: failure.message,
      fields: effectiveFrom === '' ? { rows: apiMessage } : { effectiveFrom: apiMessage },
    };
  }
  if (code === 'payroll_version_overlaps_locked_run') {
    return {
      status: 'error',
      message: failure.message,
      fields: { effectiveFrom: apiMessage },
    };
  }
  if (code === 'conflict') {
    return {
      status: 'error',
      message: 'Someone changed this component. Close this window and open it again.',
      fields: {},
    };
  }
  if (code === 'unprocessable') {
    return { status: 'error', message: apiMessage, fields: {} };
  }
  return { status: 'error', message: 'Something went wrong. Try again.', fields: {} };
}
