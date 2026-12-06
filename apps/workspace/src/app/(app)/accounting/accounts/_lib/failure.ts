import { ErrorBodySchema } from '@bos/contracts';

import { isIdempotencyInProgress } from '@/components/p2/quote-builder/failure';
import { ApiError } from '@/lib/api';
import { currencyNotEnabledText } from '@/lib/kernel-ui';

/**
 * Words for every refusal the chart of accounts screen can get, keyed on what the person was trying to do. Pure apart
 * from the `ApiError` class. The chart's own 409 and 422 codes get their own words; the API's text is shown for a 400
 * (it names fields, never values).
 */

export type GlOp = 'load' | 'save' | 'withdraw';

export interface GlFailure {
  message: string;
  /** The page is out of date: offer a reload instead of a retry. */
  reload: boolean;
  /**
   * True for a final answer (a 4xx other than the in-progress 409, 408 and 429): the next try is a new decision and
   * gets a new Idempotency-Key. False means the first call may have landed, so the same key goes again.
   */
  definite: boolean;
  status: number;
}

const DID_NOT_RESPOND = 'The platform did not respond. Nothing was lost; try again in a moment.';

const CODE_WORDS: Record<string, string> = {
  gl_account_code_taken: 'That code is already used by another account.',
  gl_account_has_lines:
    'This account already has journal lines, so it cannot change whether it is postable or a control account.',
  gl_account_in_use:
    'This account is still used by a role, a link or a child account. Change those first.',
  gl_chart_not_empty: 'The chart already has accounts.',
  gl_account_parent_invalid: 'Choose a parent that is a heading of the same type.',
  gl_role_account_type_mismatch: 'This role needs an account of another type.',
  gl_role_account_not_postable: 'Choose a postable, active account.',
  gl_link_purpose_invalid: 'These rows cannot be linked yet.',
  NO_ELIGIBLE_APPROVER:
    'No other Finance person can approve this change. Ask an administrator to add one.',
};

function fieldsOf(err: ApiError): {
  code?: string | undefined;
  reason?: string | undefined;
  message?: string | undefined;
} {
  const parsed = ErrorBodySchema.safeParse(err.body);
  if (!parsed.success) return {};
  const e = parsed.data.error;
  return { code: e.code, reason: e.reason, message: e.message };
}

function forbidden(reason: string | undefined): string {
  if (reason === 'not_requester')
    return 'Only the person who asked for this change can withdraw it.';
  if (reason === 'mfa_required') {
    return 'This action needs a second sign-in step (MFA). Sign in again with it, then retry.';
  }
  if (reason === 'inactive_user') {
    return 'Your account is not active. Ask an administrator to restore it.';
  }
  return 'Your roles do not allow this. Ask an administrator if you need it.';
}

const STALE: Record<GlOp, string> = {
  load: 'The chart of accounts changed since you opened it. Reload and try again.',
  save: 'This account or setting changed since you opened it. Reload and try again.',
  withdraw:
    'This change is no longer waiting for approval, or it changed since you opened it. Reload to see where it stands.',
};

/** Turns anything a chart of accounts action or page caught into words, a reload flag and the key rule. */
export function glFailure(err: unknown, op: GlOp): GlFailure {
  if (!(err instanceof ApiError)) {
    return { message: DID_NOT_RESPOND, reload: false, definite: false, status: 0 };
  }
  const { status } = err;
  const { code, reason, message } = fieldsOf(err);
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
  if (status === 403) return { ...base, message: forbidden(reason), definite };
  if (status === 404) {
    return {
      ...base,
      message: 'We could not find that account or change. It may have been removed.',
      definite,
    };
  }
  const words = code === undefined ? undefined : CODE_WORDS[code];
  if ((status === 409 || status === 422) && words !== undefined) {
    return { ...base, message: words, definite };
  }
  if (status === 409) return { status, message: STALE[op], reload: true, definite };
  if (status === 422) {
    const switchedOff = currencyNotEnabledText(err);
    if (switchedOff !== undefined) return { ...base, message: switchedOff, definite };
    return {
      ...base,
      message:
        message !== undefined && message !== ''
          ? message
          : 'The platform could not accept this change as it stands.',
      definite,
    };
  }
  if (status === 400) {
    return {
      ...base,
      message:
        message !== undefined && message !== ''
          ? `The platform did not accept this: ${message}`
          : 'The platform did not accept this change. Check what you entered and try again.',
      definite,
    };
  }
  return { ...base, message: DID_NOT_RESPOND, definite: false };
}
