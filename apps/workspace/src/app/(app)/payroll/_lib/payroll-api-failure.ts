import { ErrorBodySchema } from '@bos/contracts';

import { isIdempotencyInProgress } from '@/components/p2/quote-builder/failure';
import { ApiError } from '@/lib/api';

import { DID_NOT_RESPOND } from '../../procurement/orders/_lib/failure-core';

export interface PayrollApiFailure {
  message: string;
  /** The page is out of date: offer a reload instead of a retry. */
  reload: boolean;
  /**
   * True for a final answer (a 4xx other than the in-progress 409, 408 and 429): the next try is
   * a new decision and gets a new Idempotency-Key. False means the first call may have landed,
   * so the same key goes again.
   */
  definite: boolean;
  status: number;
}

export interface PayrollFailureConfig {
  noPermission: string;
  sodMessage?: string;
  stale: string;
  conflict?: (
    code: string | undefined,
    message: string | undefined,
  ) => { message: string; reload?: boolean } | undefined;
  unprocessable?: (code: string | undefined, message: string | undefined) => string | undefined;
}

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

export function nonEmpty(value: string | undefined, fallback: string): string {
  return value !== undefined && value !== '' ? value : fallback;
}

export function payrollApiFailure(err: unknown, config: PayrollFailureConfig): PayrollApiFailure {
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
    if (config.sodMessage !== undefined && reason === 'separation_of_duties') {
      return { ...base, message: config.sodMessage, definite };
    }
    return { ...base, message: config.noPermission, definite };
  }
  if (status === 404) {
    return { ...base, message: nonEmpty(message, 'We could not find that record.'), definite };
  }
  if (status === 409) {
    const mapped = config.conflict?.(code, message);
    if (mapped !== undefined) {
      return { ...base, message: mapped.message, reload: mapped.reload ?? false, definite };
    }
    return { ...base, message: config.stale, reload: true, definite };
  }
  if (status === 422) {
    const mapped = config.unprocessable?.(code, message);
    return {
      ...base,
      message: mapped ?? nonEmpty(message, 'The platform could not accept this as it stands.'),
      definite,
    };
  }
  if (status === 400) {
    return {
      ...base,
      message: nonEmpty(
        message,
        'The platform did not accept this request. Check what you entered and try again.',
      ),
      definite,
    };
  }
  return { ...base, message: DID_NOT_RESPOND, definite: false };
}
