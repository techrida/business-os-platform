// Turns a failed KYB call (open a case, attach a document, submit) into a sentence a person can act
// on. Pure (no server-only import), so the actions and their tests can use it.
//
// Why not `failureOf` alone: every refusal of the verification service is a 409 with the generic
// code `conflict`, and only the message tells them apart ("Required documents are missing: ...",
// "A case in status submitted cannot be changed", "This record was changed by someone else ...").
// A refused attach (422) names its cause with a code (expiry_required, not_on_checklist,
// document_not_in_case), and each gets its own sentence. Only keys we know are echoed from the
// message, never free text.

import { CHECKLIST_ITEM_KEYS, type ChecklistItem } from '@bos/contracts';

import { describeFailure } from '@/lib/kernel-ui';
import { infectedFileMessage } from '@/lib/infected-file';

import { CHECKLIST_LABEL } from '../customers/format';
import { isIdempotencyInProgress, STILL_SAVING_MESSAGE } from '../quote-builder/failure';

export type KybContext = 'open' | 'attach' | 'submit';

export interface KybFailure {
  message: string;
  /** True when the page is out of date, so the person should reload it. */
  reload: boolean;
  /** True when the uploaded file is not this case's, so it must be uploaded again. */
  reupload: boolean;
  /** The form field the refusal is about; editing it clears the refusal. */
  field?: 'expiresOn';
}

interface ErrorLike {
  status?: unknown;
  body?: unknown;
}

function errorFields(body: unknown): {
  code?: string | undefined;
  message: string;
  reason?: string | undefined;
} {
  const e = (body as { error?: Record<string, unknown> } | null | undefined)?.error;
  const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  return { code: text(e?.code), message: text(e?.message) ?? '', reason: text(e?.reason) };
}

export const EXPIRY_REQUIRED_MESSAGE =
  'This document needs its expiry date. Enter the date on the certificate, then save.';

const MISSING = /^Required documents are missing: (.+)$/;

/** The labels of the checklist items named in a "Required documents are missing" message. */
export function missingLabels(message: string): string[] {
  const list = MISSING.exec(message)?.[1];
  if (list === undefined) return [];
  const known: readonly string[] = CHECKLIST_ITEM_KEYS;
  return list
    .split(',')
    .map((k) => k.trim())
    .filter((k) => known.includes(k))
    .map((k) => CHECKLIST_LABEL[k as ChecklistItem['key']]);
}

export function kybFailure(err: unknown, context: KybContext): KybFailure {
  const status = Number((err as ErrorLike | null | undefined)?.status ?? 0);
  const { code, message, reason } = errorFields((err as ErrorLike | null | undefined)?.body);

  if (status === 409) {
    if (isIdempotencyInProgress(err))
      return { message: STILL_SAVING_MESSAGE, reload: false, reupload: false };
    const infected = infectedFileMessage(err);
    if (infected !== undefined) return { message: infected, reload: false, reupload: false };

    if (MISSING.test(message)) {
      const labels = missingLabels(message);
      return {
        message:
          labels.length > 0
            ? `These required documents still have no file: ${labels.join(', ')}. Attach them, then submit.`
            : 'This case needs at least one required document before it can be submitted.',
        reload: false,
        reupload: false,
      };
    }
    if (/cannot be (changed|submitted)/.test(message)) {
      return {
        message:
          context === 'submit'
            ? 'This case is no longer a draft. It may already have been submitted. Reload to see where it stands.'
            : 'This case can no longer be changed because it was submitted or decided. Reload to see where it stands.',
        reload: true,
        reupload: false,
      };
    }
    if (/changed by someone else/.test(message)) {
      return {
        message:
          'Someone else changed this case after you opened it. Reload to see the latest, then try again.',
        reload: true,
        reupload: false,
      };
    }
  }

  if (status === 422 && context === 'attach') {
    if (code === 'document_not_in_case') {
      return {
        message: 'That file does not belong to this case. Choose the file again and upload it.',
        reload: false,
        reupload: true,
      };
    }
    if (code === 'expiry_required') {
      return {
        message: EXPIRY_REQUIRED_MESSAGE,
        reload: false,
        reupload: false,
        field: 'expiresOn',
      };
    }
    if (code === 'not_on_checklist') {
      return {
        message:
          "This document is not on this case's checklist. Reload the page to see the current list.",
        reload: true,
        reupload: false,
      };
    }
  }
  if (status === 422) {
    return {
      message: 'The platform did not accept this request. Check what you entered and try again.',
      reload: false,
      reupload: false,
    };
  }

  if (status === 404 && context === 'open') {
    return {
      message: 'We could not find that customer. It may have been merged or removed.',
      reload: false,
      reupload: false,
    };
  }

  const f = describeFailure(
    {
      status,
      code,
      reason,
      detail: status === 400 && message !== '' ? message : undefined,
    },
    'generic',
  );
  return { message: f.message, reload: f.reload, reupload: false };
}
