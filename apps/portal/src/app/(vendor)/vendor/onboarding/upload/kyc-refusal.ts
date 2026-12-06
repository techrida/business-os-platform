import { ApiError } from '@/lib/api';

import { codeOf } from '../../_upload/action-kit';

/**
 * Our words for each refusal of a KYC upload (follow-up portal#11), mirroring the staff side's per-code messages. The
 * API's message only tells the refusals apart; it is never shown. Undefined for anything else (`failed` words it).
 */
export function kycRefusal(
  err: unknown,
):
  | { error?: string; fieldErrors?: Partial<Record<'docType' | 'file' | 'validUntil', string>> }
  | undefined {
  if (!(err instanceof ApiError)) return undefined;
  const raw = (err.body as { error?: { message?: unknown } } | null | undefined)?.error?.message;
  const message = typeof raw === 'string' ? raw : '';
  if (err.status === 409) {
    if (message === 'This file was uploaded before the details changed. Upload it again.') {
      return {
        fieldErrors: {
          file: 'This file was uploaded before your company details changed. Upload it again.',
        },
      };
    }
    if (/^A case in status \w+ cannot be changed$/.test(message)) {
      return {
        error:
          'Your documents are being checked, so they cannot be changed now. We will tell you if anything else is needed.',
      };
    }
    return undefined;
  }
  if (err.status === 422 && codeOf(err) === 'unprocessable') {
    if (message.endsWith('needs validUntil')) {
      return {
        fieldErrors: { validUntil: 'Enter the date this certificate expires: today or later.' },
      };
    }
    if (message.includes('is not on the checklist')) {
      return {
        fieldErrors: { docType: 'This document is not on your checklist. Choose another one.' },
      };
    }
  }
  return undefined;
}
