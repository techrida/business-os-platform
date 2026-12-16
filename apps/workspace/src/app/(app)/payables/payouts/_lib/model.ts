import { RecordPayoutBodySchema, type PayoutStatus, type RecordPayoutBody } from '@bos/contracts';
import { Dec, formatKathmandu, postedAmount } from '@bos/locale';

import type { BadgeTone } from '../../../procurement/orders/_lib/model';

export const PAYOUT_STATUS: Record<PayoutStatus, { text: string; tone: BadgeTone }> = {
  recorded: { text: 'Recorded', tone: 'info' },
  confirmed: { text: 'Confirmed', tone: 'success' },
  rejected: { text: 'Rejected', tone: 'error' },
  withdrawn: { text: 'Withdrawn', tone: 'neutral' },
  reversed: { text: 'Reversed', tone: 'warning' },
};

/** A calendar date such as `paidOn` (`YYYY-MM-DD`, a Kathmandu day) as the screens show dates, e.g. `06 Dec 2026`. */
export function dayText(day: string): string {
  return formatKathmandu(new Date(`${day}T12:00:00+05:45`), 'date');
}

/** The most proof files one payout takes, as the contract allows (`RecordPayoutBodySchema`). */
export const MAX_PAYOUT_PROOFS = 5;

const FIELD_ERRORS: Record<string, string> = {
  paidOn: 'Enter the date the money was paid.',
  lines: 'Enter an amount for at least one bill.',
  bankReference: 'The reference is at most 80 characters.',
  method: 'Choose how the money was paid.',
  fromBankAccountId: 'Choose the bank account the money left from.',
  fromCashAccountId: 'Choose the cash account the money left.',
  chequeNo: 'Enter the cheque number and date.',
  proofDocumentIds: `Add at most ${MAX_PAYOUT_PROOFS} proof files.`,
};

/**
 * The body of `Record payment`. Each request line posts `amount.<lineId>`; a line left empty or `0` is not sent.
 * Errors are keyed by field, and a wrong amount by its own `amount.<lineId>`.
 */
export function readRecordPaymentForm(
  form: FormData,
  requestId: string,
): { ok: true; body: RecordPayoutBody } | { ok: false; errors: Record<string, string> } {
  const text = (name: string) => {
    const value = form.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  const amounts: { lineId: string; amount: string }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith('amount.') || typeof value !== 'string') continue;
    const amount = postedAmount(value.trim());
    // Text that is not a number goes on, so the contract refuses it instead of it vanishing.
    if (amount === '' || Number(amount) === 0) continue;
    amounts.push({ lineId: name.slice('amount.'.length), amount });
  }
  const proofs = form
    .getAll('proofDocumentIds')
    .filter((value): value is string => typeof value === 'string' && value !== '');
  const fromBankAccountId = text('fromBankAccountId');
  const fromCashAccountId = text('fromCashAccountId');
  const method = text('method');
  const chequeNo = text('chequeNo');
  const chequeDate = text('chequeDate');
  const bankReference = text('bankReference');
  const methodErrors: Record<string, string> = {};
  if (method === 'cash' && fromCashAccountId === '') {
    methodErrors['fromCashAccountId'] = FIELD_ERRORS['fromCashAccountId']!;
  }
  if (method === 'cheque' && (chequeNo === '' || chequeDate === '')) {
    methodErrors['chequeNo'] = FIELD_ERRORS['chequeNo']!;
  }
  if (Object.keys(methodErrors).length > 0) return { ok: false, errors: methodErrors };
  const parsed = RecordPayoutBodySchema.safeParse({
    paymentRequestId: requestId,
    method,
    ...(method === 'cash'
      ? { fromCashAccountId }
      : fromBankAccountId === ''
        ? {}
        : { fromBankAccountId }),
    paidOn: text('paidOn'),
    ...(bankReference === '' ? {} : { bankReference }),
    ...(method === 'cheque' ? { chequeNo, chequeDate } : {}),
    lines: amounts.map(({ lineId, amount }) =>
      lineId === 'advance'
        ? { sourceKind: 'advance', amount }
        : { sourceKind: 'payment_request_line', paymentRequestLineId: lineId, amount },
    ),
    ...(proofs.length === 0 ? {} : { proofDocumentIds: proofs }),
  });
  if (parsed.success) return { ok: true, body: parsed.data };
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const [field, index] = issue.path;
    const line = typeof index === 'number' ? amounts[index] : undefined;
    if (field === 'lines' && line !== undefined) {
      errors[`amount.${line.lineId}`] =
        'Enter an amount above zero, with up to two decimal places.';
    } else if (typeof field === 'string') {
      errors[field] ??= FIELD_ERRORS[field] ?? 'Check this field.';
    }
  }
  return { ok: false, errors };
}

/** The sum of the payouts that settled money: only `confirmed` ones. */
export function confirmedTotal(
  payouts: readonly { status: PayoutStatus; amount: string }[],
): string {
  return payouts
    .filter((p) => p.status === 'confirmed')
    .reduce((sum, p) => sum.plus(p.amount), new Dec(0))
    .toFixed(2);
}

/** The amount already claimed by payouts that still count, including recorded payouts awaiting confirmation. */
export function livePayoutTotal(
  payouts: readonly { status: PayoutStatus; amount: string }[],
): string {
  return payouts
    .filter((p) => p.status === 'recorded' || p.status === 'confirmed')
    .reduce((sum, p) => sum.plus(p.amount), new Dec(0))
    .toFixed(2);
}

/** `total` minus `paid`, never below zero, as a two-decimal string. */
export function leftToPay(total: string, paid: string): string {
  const left = new Dec(total).minus(paid);
  return (left.isNegative() ? new Dec(0) : left).toFixed(2);
}

/**
 * What each request line has left for a new payout: its amount minus the lines of every payout that still counts
 * (`recorded` or `confirmed`). Only the form's default; the API checks the limit again.
 */
export function leftByLine(
  lines: readonly { id: string; amount: string }[],
  payouts: readonly {
    status: PayoutStatus;
    lines: readonly { paymentRequestLineId: string | null; amount: string }[];
  }[],
): Map<string, string> {
  const taken = new Map<string, Dec>();
  for (const payout of payouts) {
    if (payout.status !== 'recorded' && payout.status !== 'confirmed') continue;
    for (const line of payout.lines) {
      if (line.paymentRequestLineId === null) continue;
      const before = taken.get(line.paymentRequestLineId) ?? new Dec(0);
      taken.set(line.paymentRequestLineId, before.plus(line.amount));
    }
  }
  return new Map(
    lines.map((line) => [line.id, leftToPay(line.amount, (taken.get(line.id) ?? 0).toString())]),
  );
}
