import type { BankEntryKind, RecordBankEntryBody, PostingEventV2 } from '@bos/contracts';
import type { BankEntryRow } from '@bos/db';
import { kathmanduDate } from '@bos/locale';
import { ForbiddenException } from '@nestjs/common';
import Decimal from 'decimal.js';

import type { Actor } from '../../platform/db/tx';

export type AccountRef = { kind: 'bank' | 'cash'; id: string };
export type PostingComponent = PostingEventV2['components'][number];

export function money2(value: string | Decimal): string {
  return new Decimal(value).toFixed(2);
}

export function entryAccountsViolation(
  body: Pick<
    RecordBankEntryBody,
    'kind' | 'fromBankAccountId' | 'fromCashAccountId' | 'toBankAccountId' | 'toCashAccountId'
  >,
): string | null {
  const from = [body.fromBankAccountId, body.fromCashAccountId].filter(
    (id): id is string => id !== undefined,
  );
  const to = [body.toBankAccountId, body.toCashAccountId].filter(
    (id): id is string => id !== undefined,
  );
  if (from.length > 1 || to.length > 1) return 'Choose two different active accounts';

  const validByKind = {
    transfer:
      body.fromBankAccountId !== undefined &&
      body.toBankAccountId !== undefined &&
      body.fromCashAccountId === undefined &&
      body.toCashAccountId === undefined &&
      body.fromBankAccountId !== body.toBankAccountId,
    bank_charge:
      body.fromBankAccountId !== undefined &&
      body.fromCashAccountId === undefined &&
      body.toBankAccountId === undefined &&
      body.toCashAccountId === undefined,
    interest:
      body.toBankAccountId !== undefined &&
      body.toCashAccountId === undefined &&
      body.fromBankAccountId === undefined &&
      body.fromCashAccountId === undefined,
    cash_deposit:
      body.fromCashAccountId !== undefined &&
      body.toBankAccountId !== undefined &&
      body.fromBankAccountId === undefined &&
      body.toCashAccountId === undefined,
    cash_withdrawal:
      body.fromBankAccountId !== undefined &&
      body.toCashAccountId !== undefined &&
      body.fromCashAccountId === undefined &&
      body.toBankAccountId === undefined,
  } satisfies Record<BankEntryKind, boolean>;
  return validByKind[body.kind] ? null : 'Choose two different active accounts';
}

type AccountSideFields = {
  kind: BankEntryKind;
  fromBankAccountId?: string | null | undefined;
  fromCashAccountId?: string | null | undefined;
  toBankAccountId?: string | null | undefined;
  toCashAccountId?: string | null | undefined;
};

export function entrySides(entry: AccountSideFields): {
  from: AccountRef | null;
  to: AccountRef | null;
} {
  const from = entry.fromBankAccountId
    ? { kind: 'bank' as const, id: entry.fromBankAccountId }
    : entry.fromCashAccountId
      ? { kind: 'cash' as const, id: entry.fromCashAccountId }
      : null;
  const to = entry.toBankAccountId
    ? { kind: 'bank' as const, id: entry.toBankAccountId }
    : entry.toCashAccountId
      ? { kind: 'cash' as const, id: entry.toCashAccountId }
      : null;
  return { from, to };
}

export function entryComponents(
  entry: Pick<
    BankEntryRow,
    'kind' | 'fromBankAccountId' | 'fromCashAccountId' | 'toBankAccountId' | 'toCashAccountId'
  >,
  amount: string,
  amountNpr: string,
): PostingComponent[] {
  const { from, to } = entrySides(entry);
  const component = (key: string, account: AccountRef): PostingComponent => ({
    key,
    amount,
    amountNpr,
    link: {
      ownerType: account.kind === 'bank' ? 'company_bank_account' : 'cash_account',
      ownerId: account.id,
    },
  });
  switch (entry.kind) {
    case 'transfer':
    case 'cash_deposit':
    case 'cash_withdrawal':
      if (!from || !to) throw new Error(`invalid ${entry.kind} account sides`);
      return [component('transfer_out', from), component('transfer_in', to)];
    case 'bank_charge':
      if (!from) throw new Error('invalid bank_charge account sides');
      return [component('bank_charge', from)];
    case 'interest':
      if (!to) throw new Error('invalid interest account sides');
      return [component('interest', to)];
  }
}

export function bookLines(
  opening: string,
  lines: readonly { debitNpr: string; amount: string }[],
): { moneyIn: string; moneyOut: string; balance: string }[] {
  let balance = new Decimal(opening);
  return lines.map((line) => {
    const amount = new Decimal(line.amount);
    const isIn = new Decimal(line.debitNpr).gt(0);
    const moneyIn = isIn ? amount : new Decimal(0);
    const moneyOut = isIn ? new Decimal(0) : amount;
    balance = balance.plus(moneyIn).minus(moneyOut);
    return {
      moneyIn: money2(moneyIn),
      moneyOut: money2(moneyOut),
      balance: money2(balance),
    };
  });
}

export const BANK_ENTRY_KIND_LABELS: Record<BankEntryKind, string> = {
  transfer: 'Transfer',
  bank_charge: 'Bank charge',
  interest: 'Interest',
  cash_deposit: 'Cash deposit',
  cash_withdrawal: 'Cash withdrawal',
};

export function kathmanduDay(date: Date): string {
  const { y, m, d } = kathmanduDate(date);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function userIdOf(actor: Actor): string {
  if (actor.kind !== 'user') {
    throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
  }
  return actor.id;
}
