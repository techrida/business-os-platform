import type { BankEntryKind, RecordBankEntryBody, PostingEventV2 } from '@bos/contracts';
import type { BankEntryRow } from '@bos/db';
import type { Actor } from '../../platform/db/tx';
import type Decimal from 'decimal.js';

export type AccountRef = { kind: 'bank' | 'cash'; id: string };
export type PostingComponent = PostingEventV2['components'][number];

export function money2(_value: string | Decimal): string {
  throw new Error('not implemented');
}

export function entryAccountsViolation(
  _body: Pick<RecordBankEntryBody, 'kind' | 'fromBankAccountId' | 'fromCashAccountId' | 'toBankAccountId' | 'toCashAccountId'>,
): string | null {
  throw new Error('not implemented');
}

export function entrySides(
  _entry: Pick<BankEntryRow, 'kind' | 'fromBankAccountId' | 'fromCashAccountId' | 'toBankAccountId' | 'toCashAccountId'>,
): { from: AccountRef | null; to: AccountRef | null } {
  throw new Error('not implemented');
}

export function entryComponents(
  _entry: Pick<BankEntryRow, 'kind' | 'fromBankAccountId' | 'fromCashAccountId' | 'toBankAccountId' | 'toCashAccountId'>,
  _amount: string,
  _amountNpr: string,
): PostingComponent[] {
  throw new Error('not implemented');
}

export function bookLines(
  _opening: string,
  _lines: readonly { debitNpr: string; amount: string }[],
): { moneyIn: string; moneyOut: string; balance: string }[] {
  throw new Error('not implemented');
}

export const BANK_ENTRY_KIND_LABELS: Record<BankEntryKind, string> = {
  transfer: 'Transfer',
  bank_charge: 'Bank charge',
  interest: 'Interest',
  cash_deposit: 'Cash deposit',
  cash_withdrawal: 'Cash withdrawal',
};

export function kathmanduDay(_date: Date): string {
  throw new Error('not implemented');
}

export function userIdOf(_actor: Actor): string {
  throw new Error('not implemented');
}
