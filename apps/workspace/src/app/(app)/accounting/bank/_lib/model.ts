import {
  BankEntryKindSchema,
  BankEntryStatusSchema,
  CHEQUE_STATUSES,
  ChequeStatusSchema,
  RecordBankEntryBodySchema,
  type BankEntryKind,
  type BankEntryStatus,
  type ChequeStatus,
  type RecordBankEntryBody,
} from '@bos/contracts';
import { z } from 'zod';

import type { BadgeTone } from '../../../procurement/orders/_lib/model';

export const BANK_ENTRY_KIND_LABELS: Record<BankEntryKind, string> = {
  transfer: 'Transfer',
  bank_charge: 'Bank charge',
  interest: 'Interest',
  cash_deposit: 'Cash deposit',
  cash_withdrawal: 'Cash withdrawal',
};

export const BANK_ENTRY_STATUS: Record<BankEntryStatus, { text: string; tone: BadgeTone }> = {
  recorded: { text: 'Recorded', tone: 'info' },
  confirmed: { text: 'Confirmed', tone: 'success' },
  reversed: { text: 'Reversed', tone: 'warning' },
};

export const CHEQUE_STATUS: Record<ChequeStatus, { text: string; tone: BadgeTone }> = {
  open: { text: 'Open', tone: 'info' },
  cleared: { text: 'Cleared', tone: 'success' },
  bounced: { text: 'Bounced', tone: 'error' },
  cancelled: { text: 'Cancelled', tone: 'neutral' },
  stale: { text: 'Stale', tone: 'neutral' },
};

export function parseAccountChoice(raw: string): { kind: 'bank' | 'cash'; id: string } | null {
  const match = /^(bank|cash):(.+)$/.exec(raw);
  if (!match || !z.guid().safeParse(match[2]).success) return null;
  return { kind: match[1] as 'bank' | 'cash', id: match[2]! };
}

export function readBankEntryForm(
  form: FormData,
): { ok: true; body: RecordBankEntryBody } | { ok: false; errors: Record<string, string> } {
  const get = (name: string) => {
    const value = form.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  const kind = get('kind');
  const currency = get('currency');
  const from = get('from') === '' ? null : parseAccountChoice(get('from'));
  const to = get('to') === '' ? null : parseAccountChoice(get('to'));
  const body: Record<string, unknown> = {
    kind,
    amount: get('amount'),
    currency,
    entryDate: get('entryDate'),
    ...(from?.kind === 'bank' ? { fromBankAccountId: from.id } : {}),
    ...(from?.kind === 'cash' ? { fromCashAccountId: from.id } : {}),
    ...(to?.kind === 'bank' ? { toBankAccountId: to.id } : {}),
    ...(to?.kind === 'cash' ? { toCashAccountId: to.id } : {}),
    ...(get('reference') ? { reference: get('reference') } : {}),
    ...(get('memo') ? { memo: get('memo') } : {}),
    ...(currency !== 'NPR' && get('fxRate') ? { fxRate: get('fxRate') } : {}),
    ...(currency !== 'NPR' && get('fxSource') ? { fxSource: get('fxSource') } : {}),
    ...(currency !== 'NPR' && get('fxDate') ? { fxDate: get('fxDate') } : {}),
  };
  const parsed = RecordBankEntryBodySchema.safeParse(body);
  const errors: Record<string, string> = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? '');
      if (errors[key]) continue;
      errors[key] =
        key === 'amount'
          ? 'Enter an amount above zero, with at most two decimals.'
          : key === 'entryDate'
            ? 'Enter the date the money moved.'
            : key === 'fromBankAccountId' || key === 'fromCashAccountId'
              ? 'Choose the account the money left.'
              : key === 'toBankAccountId' || key === 'toCashAccountId'
                ? 'Choose the account the money arrived in.'
                : key === 'kind'
                  ? 'Choose an entry kind.'
                  : key === 'currency'
                    ? 'Choose a currency.'
                    : 'Check this field.';
    }
  }
  if (
    from === null &&
    ['transfer', 'bank_charge', 'cash_deposit', 'cash_withdrawal'].includes(kind)
  )
    errors.from = 'Choose the account the money left.';
  if (to === null && ['transfer', 'interest', 'cash_deposit', 'cash_withdrawal'].includes(kind))
    errors.to = 'Choose the account the money arrived in.';
  if (Object.keys(errors).length === 0 && parsed.success) return { ok: true, body: parsed.data };
  return { ok: false, errors };
}

export function bankEntryStatus(value: string): BankEntryStatus | null {
  const parsed = BankEntryStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function chequeStatus(value: string): ChequeStatus | null {
  const parsed = ChequeStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function bankEntryKind(value: string): BankEntryKind | null {
  const parsed = BankEntryKindSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const CHEQUE_STATUS_VALUES: readonly ChequeStatus[] = CHEQUE_STATUSES;
