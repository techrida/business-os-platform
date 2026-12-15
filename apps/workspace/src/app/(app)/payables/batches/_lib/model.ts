import {
  ConfirmPayoutBatchBodySchema,
  CreatePayoutBatchBodySchema,
  type CreatePayoutBatchBody,
  type ConfirmPayoutBatchBody,
  type PayoutBatchStatus,
} from '@bos/contracts';

import type { BadgeTone } from '../../../procurement/orders/_lib/model';

export const BATCH_STATUS: Record<PayoutBatchStatus, { text: string; tone: BadgeTone }> = {
  draft: { text: 'Draft', tone: 'neutral' },
  exported: { text: 'Exported', tone: 'info' },
  confirmed: { text: 'Confirmed', tone: 'success' },
  cancelled: { text: 'Cancelled', tone: 'neutral' },
};

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

export function readCreateBatchForm(
  form: FormData,
): { ok: true; body: CreatePayoutBatchBody } | { ok: false; errors: Record<string, string> } {
  const fromBankAccountId = text(form, 'fromBankAccountId');
  const payoutIds = form
    .getAll('payoutIds')
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .map((value) => value.trim());
  const parsed = CreatePayoutBatchBodySchema.safeParse({ fromBankAccountId, payoutIds });
  if (parsed.success) return { ok: true, body: parsed.data };

  const errors: Record<string, string> = {};
  if (
    fromBankAccountId === '' ||
    parsed.error.issues.some((issue) => issue.path[0] === 'fromBankAccountId')
  ) {
    errors.fromBankAccountId = 'Choose the paying account.';
  }
  if (
    payoutIds.length === 0 ||
    parsed.error.issues.some((issue) => issue.path[0] === 'payoutIds')
  ) {
    errors.payoutIds = 'Tick at least one payment.';
  }
  return { ok: false, errors };
}

export function readConfirmBatchForm(
  form: FormData,
  payoutIds: readonly string[],
): { ok: true; body: ConfirmPayoutBatchBody } | { ok: false; errors: Record<string, string> } {
  const results = payoutIds.map((payoutId) => {
    const bankReference = text(form, `bankReference.${payoutId}`);
    const failureReason = text(form, `failureReason.${payoutId}`);
    return {
      payoutId,
      outcome: text(form, `outcome.${payoutId}`),
      ...(bankReference === '' ? {} : { bankReference }),
      ...(failureReason === '' ? {} : { failureReason }),
    };
  });
  const soleEligibleReason = text(form, 'soleEligibleReason');
  const parsed = ConfirmPayoutBatchBodySchema.safeParse({
    expectedVersion: Number(text(form, 'expectedVersion')),
    ...(soleEligibleReason === '' ? {} : { soleEligibleReason }),
    results,
  });
  if (parsed.success) return { ok: true, body: parsed.data };

  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    if (issue.path[0] === 'expectedVersion') {
      errors.expectedVersion = 'This form is out of date.';
    } else if (
      issue.path[0] === 'results' &&
      typeof issue.path[1] === 'number' &&
      issue.path[2] === 'failureReason'
    ) {
      const payoutId = payoutIds[issue.path[1]];
      if (payoutId !== undefined) {
        errors[`${payoutId}.failureReason`] = 'Say why the bank did not pay this payment.';
      }
    }
  }
  if (payoutIds.length === 0 || Object.keys(errors).length === 0) {
    errors.payoutIds = 'This form is out of date.';
  }
  return { ok: false, errors };
}
