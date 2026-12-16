import { ErrorBodySchema } from '@bos/contracts';

import { isIdempotencyInProgress } from '@/components/p2/quote-builder/failure';
import { ApiError } from '@/lib/api';

export type SalaryOp = 'load' | 'save' | 'change';

export interface SalaryFailure {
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

const DID_NOT_RESPOND = 'The platform did not respond. Nothing was lost; try again in a moment.';

const STALE: Record<SalaryOp, string> = {
  load: 'This salary record changed since you opened it. Reload and try again.',
  save: 'This salary structure changed since you opened it. Reload and try again.',
  change: 'This salary record changed since you opened it. Reload and try again.',
};

function fieldsOf(err: ApiError): {
  code?: string | undefined;
  message?: string | undefined;
} {
  const parsed = ErrorBodySchema.safeParse(err.body);
  if (!parsed.success) return {};
  const error = parsed.data.error;
  return { code: error.code, message: error.message };
}

/** Turns anything a salary action or page caught into words, a reload flag and the key rule. */
export function salaryFailure(err: unknown, op: SalaryOp): SalaryFailure {
  if (!(err instanceof ApiError)) {
    return { message: DID_NOT_RESPOND, reload: false, definite: false, status: 0 };
  }
  const { status } = err;
  const { code, message } = fieldsOf(err);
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
    return { ...base, message: 'Your roles do not include salaries.', definite };
  }
  if (status === 404) {
    return {
      ...base,
      message: message !== undefined && message !== '' ? message : 'We could not find that record.',
      definite,
    };
  }
  if (status === 409) {
    if (code === 'salary_change_pending') {
      return {
        ...base,
        message: 'A change is already waiting for approval. Reload the page.',
        reload: true,
        definite,
      };
    }
    if (code === 'salary_effective_in_locked_run') {
      return {
        ...base,
        message: 'A locked payroll run already covers that day. Choose a later day.',
        definite,
      };
    }
    if (code === 'conflict') {
      return {
        ...base,
        message: 'Someone changed this structure. Reload the page and try again.',
        reload: true,
        definite,
      };
    }
    if (code === 'salary_structure_name_taken') {
      return {
        ...base,
        message:
          message !== undefined && message !== ''
            ? message
            : 'Another salary structure is already called that name',
        definite,
      };
    }
    if (code === 'invalid_transition') {
      return {
        ...base,
        message: message !== undefined && message !== '' ? message : 'This salary cannot change',
        definite,
      };
    }
    if (code === 'not_found') {
      return {
        ...base,
        message:
          message !== undefined && message !== '' ? message : 'The salary change was not found',
        definite,
      };
    }
    return { ...base, message: STALE[op], reload: true, definite };
  }
  if (status === 422) {
    if (code === 'salary_amounts_invalid') {
      return {
        ...base,
        message:
          message !== undefined && message !== ''
            ? message
            : 'The salary amounts are not valid',
        definite,
      };
    }
    if (code === 'NO_ELIGIBLE_APPROVER') {
      return {
        ...base,
        message:
          'Nobody else may approve this change. Ask the Founder who should approve salary changes.',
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
