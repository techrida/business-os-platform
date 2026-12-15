import { OPENING_ITEM_CSV_COLUMNS } from '@bos/contracts';
import { moneyToString } from '@bos/money-rules';
import { describe, expect, it } from 'vitest';

import {
  checkOpeningRows,
  isExpired,
  openingCarryKey,
  openAtStart,
  openAtStartNpr,
  type OpeningParty,
} from './gl-opening.rules';

const columns: Record<(typeof OPENING_ITEM_CSV_COLUMNS)[number], string> = {
  side: 'receivable',
  party_code: 'C-001',
  document_number: 'INV-1',
  document_date: '2026-06-01',
  due_date: '',
  currency: 'NPR',
  amount: '10.00',
  fx_rate: '',
};

const parties = new Map<string, OpeningParty>([
  ['C-001', { id: '00000000-0000-4000-8000-000000000001', kind: 'customer' }],
  ['V-001', { id: '00000000-0000-4000-8000-000000000002', kind: 'vendor' }],
]);

function checkRow(overrides: Partial<typeof columns> = {}) {
  const values = { ...columns, ...overrides };
  return checkOpeningRows([OPENING_ITEM_CSV_COLUMNS.map((column) => values[column])], {
    booksStartDate: '2026-07-17',
    parties,
    committedKeys: new Set(),
    newId: () => '00000000-0000-4000-8000-000000000003',
  })[0]!;
}

describe('opening item row rules', () => {
  it.each([
    ['document_number', '=cmd', 'A cell starts like a spreadsheet formula'],
    ['side', 'debit', 'side must be receivable or payable'],
    ['party_code', '', 'party_code is empty'],
    ['party_code', 'X-9', 'No customer or vendor has the code X-9'],
    ['document_number', '', 'document_number must hold 1 to 80 characters'],
    ['document_number', 'A'.repeat(81), 'document_number must hold 1 to 80 characters'],
    ['document_date', '2026-02-30', 'document_date must be a date like 2026-07-16'],
    ['document_date', '2026-07-17', 'document_date must be before the books start date 2026-07-17'],
    ['due_date', 'not-a-date', 'due_date must be empty or a date'],
    ['due_date', '2026-05-31', 'due_date cannot be before document_date'],
    ['currency', 'EUR', 'currency must be NPR, INR or USD'],
    ['amount', '-5', 'amount must be above zero with at most 2 decimals'],
    ['amount', '1.001', 'amount must be above zero with at most 2 decimals'],
    ['fx_rate', '2', 'fx_rate must be empty or 1 for NPR'],
    ['currency', 'USD', 'fx_rate is needed for INR and USD'],
  ] as const)('marks %s=%s with its exact reason', (column, value, message) => {
    const row = checkRow({ [column]: value } as Partial<typeof columns>);
    expect(row.status).toBe('error');
    expect(row.errors).toEqual([message]);
  });

  it('rejects a customer on a payable row and a formula-like party code', () => {
    expect(checkRow({ side: 'payable' }).errors).toEqual(['C-001 is not a vendor']);
    expect(checkRow({ party_code: '=SUM(A1:A2)' }).errors).toEqual([
      'A cell starts like a spreadsheet formula',
      'No customer or vendor has the code =SUM(A1:A2)',
    ]);
    expect(checkRow({ currency: 'USD', fx_rate: 'not-a-rate' }).errors).toEqual([
      'fx_rate is needed for INR and USD',
    ]);
  });

  it('accepts a valid receivable and computes its NPR amount', () => {
    const row = checkRow();
    expect(row).toMatchObject({
      line: 2,
      side: 'receivable',
      partyId: parties.get('C-001')!.id,
      documentNumber: 'INV-1',
      documentDate: '2026-06-01',
      dueDate: null,
      currency: 'NPR',
      amount: '10.00',
      fxRate: '1',
      amountNpr: '10.00',
      status: 'valid',
      errors: [],
    });
  });

  it('subtracts allocations made before the start and converts the remaining amount to NPR', () => {
    expect(moneyToString(openAtStart('5000.00', '2000.00'))).toBe('3000.00');
    expect(
      moneyToString(
        openAtStartNpr({ amount: '10.00', currency: 'USD', fxRate: '133.456789' }, '0.00'),
      ),
    ).toBe('1334.57');
  });

  it('expires a preview after seven days, but not at exactly seven days', () => {
    const createdAt = new Date('2026-07-01T00:00:00.000Z');
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    expect(isExpired(createdAt, new Date(createdAt.getTime() + sevenDays))).toBe(false);
    expect(isExpired(createdAt, new Date(createdAt.getTime() + sevenDays + 1))).toBe(true);
  });

  it('chooses the opening carry component by side and direction', () => {
    expect(openingCarryKey('receivable', 'debit')).toBe('opening_receivable');
    expect(openingCarryKey('receivable', 'credit')).toBe('opening_customer_advance');
    expect(openingCarryKey('payable', 'credit')).toBe('opening_payable');
    expect(openingCarryKey('payable', 'debit')).toBe('opening_vendor_advance');
  });
});
