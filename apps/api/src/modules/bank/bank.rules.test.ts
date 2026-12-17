import { describe, expect, it } from 'vitest';

import type { RecordBankEntryBody } from '@bos/contracts';
import type { BankEntryRow } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';

import {
  BANK_ENTRY_KIND_LABELS,
  bookLines,
  entryAccountsViolation,
  entryComponents,
  entrySides,
  money2,
} from './bank.rules';

type EntryAccounts = Pick<
  RecordBankEntryBody,
  'kind' | 'fromBankAccountId' | 'fromCashAccountId' | 'toBankAccountId' | 'toCashAccountId'
>;
type EntrySides = Pick<
  BankEntryRow,
  'kind' | 'fromBankAccountId' | 'fromCashAccountId' | 'toBankAccountId' | 'toCashAccountId'
>;

describe('bank entry rules', () => {
  it.each([
    [
      'transfer uses two different bank accounts',
      { kind: 'transfer', fromBankAccountId: 'a', toBankAccountId: 'b' },
      null,
    ],
    ['bank charge uses a bank account', { kind: 'bank_charge', fromBankAccountId: 'a' }, null],
    ['interest uses a receiving bank account', { kind: 'interest', toBankAccountId: 'a' }, null],
    [
      'cash deposit moves cash to a bank',
      { kind: 'cash_deposit', fromCashAccountId: 'c', toBankAccountId: 'a' },
      null,
    ],
    [
      'cash withdrawal moves bank money to cash',
      { kind: 'cash_withdrawal', fromBankAccountId: 'a', toCashAccountId: 'c' },
      null,
    ],
    [
      'transfer requires its receiving account',
      { kind: 'transfer', fromBankAccountId: 'a' },
      'Choose two different active accounts',
    ],
    [
      'transfer cannot use a cash account',
      { kind: 'transfer', fromBankAccountId: 'a', fromCashAccountId: 'c', toBankAccountId: 'b' },
      'Choose two different active accounts',
    ],
    [
      'transfer cannot use one account twice',
      { kind: 'transfer', fromBankAccountId: 'a', toBankAccountId: 'a' },
      'Choose two different active accounts',
    ],
    [
      'bank charge cannot have a receiving account',
      { kind: 'bank_charge', fromBankAccountId: 'a', toBankAccountId: 'b' },
      'Choose two different active accounts',
    ],
    [
      'interest cannot have a paying account',
      { kind: 'interest', fromBankAccountId: 'a', toBankAccountId: 'b' },
      'Choose two different active accounts',
    ],
    [
      'cash deposit requires a cash account',
      { kind: 'cash_deposit', toBankAccountId: 'a' },
      'Choose two different active accounts',
    ],
    [
      'cash withdrawal requires a cash receiving account',
      { kind: 'cash_withdrawal', fromBankAccountId: 'a' },
      'Choose two different active accounts',
    ],
  ] as const)('%s', (_name, body, expected) => {
    expect(entryAccountsViolation(body as EntryAccounts)).toBe(expected);
  });

  it.each([
    [
      'transfer',
      { kind: 'transfer', fromBankAccountId: 'bank-a', toBankAccountId: 'bank-b' },
      [
        {
          key: 'transfer_out',
          amount: '50.00',
          amountNpr: '55.00',
          link: { ownerType: 'company_bank_account', ownerId: 'bank-a' },
        },
        {
          key: 'transfer_in',
          amount: '50.00',
          amountNpr: '55.00',
          link: { ownerType: 'company_bank_account', ownerId: 'bank-b' },
        },
      ],
    ],
    [
      'bank charge',
      { kind: 'bank_charge', fromBankAccountId: 'bank-a' },
      [
        {
          key: 'bank_charge',
          amount: '50.00',
          amountNpr: '55.00',
          link: { ownerType: 'company_bank_account', ownerId: 'bank-a' },
        },
      ],
    ],
    [
      'interest',
      { kind: 'interest', toBankAccountId: 'bank-a' },
      [
        {
          key: 'interest',
          amount: '50.00',
          amountNpr: '55.00',
          link: { ownerType: 'company_bank_account', ownerId: 'bank-a' },
        },
      ],
    ],
    [
      'cash deposit',
      { kind: 'cash_deposit', fromCashAccountId: 'cash-a', toBankAccountId: 'bank-a' },
      [
        {
          key: 'transfer_out',
          amount: '50.00',
          amountNpr: '55.00',
          link: { ownerType: 'cash_account', ownerId: 'cash-a' },
        },
        {
          key: 'transfer_in',
          amount: '50.00',
          amountNpr: '55.00',
          link: { ownerType: 'company_bank_account', ownerId: 'bank-a' },
        },
      ],
    ],
    [
      'cash withdrawal',
      { kind: 'cash_withdrawal', fromBankAccountId: 'bank-a', toCashAccountId: 'cash-a' },
      [
        {
          key: 'transfer_out',
          amount: '50.00',
          amountNpr: '55.00',
          link: { ownerType: 'company_bank_account', ownerId: 'bank-a' },
        },
        {
          key: 'transfer_in',
          amount: '50.00',
          amountNpr: '55.00',
          link: { ownerType: 'cash_account', ownerId: 'cash-a' },
        },
      ],
    ],
  ] as const)('R2 builds the %s posting components', (_name, entry, expected) => {
    expect(entryComponents(entry as EntrySides, '50.00', '55.00')).toEqual(expected);
  });

  it('R3 runs the book balance', () => {
    expect(
      bookLines('100.00', [
        { debitNpr: '50.00', amount: '50.00' },
        { debitNpr: '0.00', amount: '30.00' },
      ]),
    ).toEqual([
      { moneyIn: '50.00', moneyOut: '0.00', balance: '150.00' },
      { moneyIn: '0.00', moneyOut: '30.00', balance: '120.00' },
    ]);
  });

  it('R4 rounds money and reads the Kathmandu day', () => {
    expect(money2('1.005')).toBe('1.01');
    expect(kathmanduDateString(new Date('2026-12-04T19:00:00Z'))).toBe('2026-12-05');
  });

  it.each([
    [
      'transfer',
      { kind: 'transfer', fromBankAccountId: 'bank-a', toBankAccountId: 'bank-b' },
      { from: { kind: 'bank', id: 'bank-a' }, to: { kind: 'bank', id: 'bank-b' } },
    ],
    [
      'bank charge',
      { kind: 'bank_charge', fromBankAccountId: 'bank-a' },
      { from: { kind: 'bank', id: 'bank-a' }, to: null },
    ],
    [
      'interest',
      { kind: 'interest', toBankAccountId: 'bank-a' },
      { from: null, to: { kind: 'bank', id: 'bank-a' } },
    ],
    [
      'cash deposit',
      { kind: 'cash_deposit', fromCashAccountId: 'cash-a', toBankAccountId: 'bank-a' },
      { from: { kind: 'cash', id: 'cash-a' }, to: { kind: 'bank', id: 'bank-a' } },
    ],
    [
      'cash withdrawal',
      { kind: 'cash_withdrawal', fromBankAccountId: 'bank-a', toCashAccountId: 'cash-a' },
      { from: { kind: 'bank', id: 'bank-a' }, to: { kind: 'cash', id: 'cash-a' } },
    ],
  ] as const)('R5 names the paying and receiving accounts for %s', (_name, entry, expected) => {
    expect(entrySides(entry as EntrySides)).toEqual(expected);
  });

  it('R6 labels the five entry kinds', () => {
    expect(BANK_ENTRY_KIND_LABELS).toEqual({
      transfer: 'Transfer',
      bank_charge: 'Bank charge',
      interest: 'Interest',
      cash_deposit: 'Cash deposit',
      cash_withdrawal: 'Cash withdrawal',
    });
  });
});
