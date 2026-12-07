import type { ContractStatus, ContractType, ContractVersionStatus } from '@bos/contracts';

import { isIdempotencyInProgress } from '@/components/p2/quote-builder/failure';

// Words, tones and failure sentences of the contract screens. Types only from @bos/contracts, and no server-only
// import: the new-contract dialog is a client component that reads COMMERCIAL_TYPES from here
// (WS/lint/client-contracts-imports.test.ts).

export const CONTRACT_STATUS_LABELS: Record<ContractStatus, string> = {
  draft: 'Draft',
  active: 'Active',
  expired: 'Expired',
  terminated: 'Terminated',
  cancelled: 'Cancelled',
};

export const CONTRACT_STATUS_TONES: Record<
  ContractStatus,
  'neutral' | 'success' | 'disabled' | 'error'
> = {
  draft: 'neutral',
  active: 'success',
  expired: 'disabled',
  terminated: 'error',
  cancelled: 'disabled',
};

export const VERSION_STATUS_LABELS: Record<ContractVersionStatus, string> = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  approved: 'Approved',
  returned: 'Returned',
  rejected: 'Rejected',
  out_for_signature: 'Out for signature',
  signed: 'Signed',
  declined: 'Declined',
  expired: 'Expired',
  superseded: 'Superseded',
  discarded: 'Discarded',
};

export const VERSION_STATUS_TONES: Record<
  ContractVersionStatus,
  'neutral' | 'info' | 'success' | 'warning' | 'error' | 'disabled'
> = {
  draft: 'neutral',
  pending_approval: 'warning',
  approved: 'success',
  returned: 'warning',
  rejected: 'error',
  out_for_signature: 'info',
  signed: 'success',
  declined: 'error',
  expired: 'disabled',
  superseded: 'disabled',
  discarded: 'disabled',
};

/** The types that sell something and so start from an accepted quotation (a client copy of COMMERCIAL_CONTRACT_TYPES). */
export const COMMERCIAL_TYPES: readonly ContractType[] = [
  'fixed_price',
  'time_material',
  'retainer_amc',
  'subscription',
  'hardware_sale',
];

export type ContractOp = 'create' | 'save' | 'submit' | 'discard' | 'revise' | 'terminate';

const VERBS: Record<ContractOp, string> = {
  create: 'created',
  save: 'saved',
  submit: 'submitted',
  discard: 'discarded',
  revise: 'revised',
  terminate: 'terminated',
};

const OUT_OF_DATE = 'This page is out of date. Reload it and try again.';

interface ErrorLike {
  status: number;
  body?: unknown;
}

const isErrorLike = (err: unknown): err is ErrorLike =>
  typeof err === 'object' && err !== null && typeof (err as ErrorLike).status === 'number';

/** The code, allow-listed reason and details of the API's error body, whatever else the body holds. */
function fieldsOf(err: ErrorLike): {
  code: string | undefined;
  reason: string | undefined;
  details: Record<string, unknown> | undefined;
} {
  const error = (err.body as { error?: unknown } | null | undefined)?.error;
  if (typeof error !== 'object' || error === null) {
    return { code: undefined, reason: undefined, details: undefined };
  }
  const e = error as { code?: unknown; reason?: unknown; details?: unknown };
  return {
    code: typeof e.code === 'string' ? e.code : undefined,
    reason: typeof e.reason === 'string' ? e.reason : undefined,
    details:
      typeof e.details === 'object' && e.details !== null
        ? (e.details as Record<string, unknown>)
        : undefined,
  };
}

/** Turns anything a contract action caught into one sentence, the field it belongs to and a reload flag. */
export function contractFailure(
  err: unknown,
  op: ContractOp,
): { message: string; field?: string; reload?: boolean } {
  const retry = { message: `The contract could not be ${VERBS[op]} right now. Try again.` };
  if (!isErrorLike(err)) return retry;
  const { status } = err;
  const { code, reason, details } = fieldsOf(err);

  if (status === 401) return { message: 'Your session ended. Sign in again to continue.' };
  if (status === 403) {
    return reason === 'separation_of_duties'
      ? { message: 'You cannot do this because you worked on this contract.' }
      : { message: 'Your roles do not include this action on contracts.' };
  }
  if (status === 404) {
    return {
      message:
        'We could not find that contract. It may have been removed, or your roles do not include it.',
    };
  }
  if (status === 409) {
    if (isIdempotencyInProgress(err)) {
      return {
        message: 'The first attempt is still being processed. Wait a moment, then try again.',
      };
    }
    switch (code) {
      case 'contract_version_not_editable':
        return { message: 'This contract version can no longer be changed.', reload: true };
      case 'contract_version_live':
        return { message: 'A version of this contract is already in progress.' };
      case 'contract_not_revisable':
        return { message: 'This contract cannot be revised now.' };
      case 'contract_not_active':
        return { message: 'This contract is not active.' };
      case 'quotation_not_accepted':
        return {
          message: 'Only an accepted quotation can become a contract.',
          field: 'quotationVersionId',
        };
      case 'contract_exists_for_quotation':
        return { message: 'This quotation already has a contract.', field: 'quotationVersionId' };
      case 'contract_route_missing':
        return { message: 'Contract approval is not set up yet. Ask an administrator.' };
      default:
        return { message: OUT_OF_DATE, reload: true };
    }
  }
  if (status === 400) {
    switch (code) {
      case 'template_not_published':
        return { message: 'The template is not published.', field: 'templateId' };
      case 'template_type_mismatch':
        return { message: 'This template is for another kind of document.', field: 'templateId' };
      case 'unknown_merge_field':
        return {
          message: `The text uses a field that does not exist: ${typeof details?.fields === 'string' ? details.fields : ''}.`,
        };
      default:
        return { message: 'Some of the details are not valid. Check them and try again.' };
    }
  }
  if (status === 422 && code === 'NO_ELIGIBLE_APPROVER') {
    return {
      message:
        'Nobody can approve this contract right now. Nothing was submitted. Ask an administrator to check the Contract approval route.',
    };
  }
  return retry;
}

const MAX_CLAUSES = 60;

/** The clauses of the editor form: `clauses.<i>.key`, `.title` and `.body`, from 0 until the first missing key. */
export function clausesFromForm(form: FormData): { key: string; title: string; body: string }[] {
  const clauses: { key: string; title: string; body: string }[] = [];
  for (let i = 0; i < MAX_CLAUSES; i += 1) {
    const key = form.get(`clauses.${i}.key`);
    if (typeof key !== 'string') break;
    const title = form.get(`clauses.${i}.title`);
    const body = form.get(`clauses.${i}.body`);
    clauses.push({
      key,
      title: typeof title === 'string' ? title : '',
      body: typeof body === 'string' ? body : '',
    });
  }
  return clauses;
}
