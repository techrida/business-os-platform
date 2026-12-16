import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { PAYOUT_STATUSES } from '@bos/contracts';
import { expect, it } from 'vitest';

import { livePayoutTotal, PAYOUT_STATUS, readRecordPaymentForm } from './model';

it('W1 every payout status has its badge text', () => {
  expect(PAYOUT_STATUSES.map((status) => PAYOUT_STATUS[status]?.text)).toEqual([
    'Recorded',
    'Confirmed',
    'Rejected',
    'Withdrawn',
    'Reversed',
  ]);
});

it('reads cash and cheque payment details into the payout body', () => {
  const body = (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [name, value] of Object.entries({
      method: 'cash',
      paidOn: '2026-12-14',
      fromCashAccountId: '11111111-1111-4111-8111-111111111111',
      'amount.44444444-4444-4444-8444-444444444444': '125.50',
      ...fields,
    }))
      form.set(name, value);
    return form;
  };

  expect(readRecordPaymentForm(body({}), '22222222-2222-4222-8222-222222222222')).toEqual({
    ok: true,
    body: {
      paymentRequestId: '22222222-2222-4222-8222-222222222222',
      method: 'cash',
      fromCashAccountId: '11111111-1111-4111-8111-111111111111',
      paidOn: '2026-12-14',
      lines: [
        {
          sourceKind: 'payment_request_line',
          paymentRequestLineId: '44444444-4444-4444-8444-444444444444',
          amount: '125.5',
        },
      ],
    },
  });

  const cheque = body({
    method: 'cheque',
    fromCashAccountId: '',
    fromBankAccountId: '33333333-3333-4333-8333-333333333333',
    chequeNo: 'CHQ-104',
    chequeDate: '2026-12-12',
  });
  expect(readRecordPaymentForm(cheque, '22222222-2222-4222-8222-222222222222')).toMatchObject({
    ok: true,
    body: { method: 'cheque', chequeNo: 'CHQ-104', chequeDate: '2026-12-12' },
  });

  expect(
    readRecordPaymentForm(
      body({ method: 'cash', fromCashAccountId: '' }),
      '22222222-2222-4222-8222-222222222222',
    ),
  ).toEqual({
    ok: false,
    errors: { fromCashAccountId: 'Choose the cash account the money left.' },
  });
  expect(
    readRecordPaymentForm(
      body({ method: 'cheque', fromCashAccountId: '', chequeNo: '' }),
      '22222222-2222-4222-8222-222222222222',
    ),
  ).toEqual({
    ok: false,
    errors: { chequeNo: 'Enter the cheque number and date.' },
  });
});

it('W2 the record form reads an advance amount as an advance line', () => {
  const form = new FormData();
  form.set('method', 'bank_transfer');
  form.set('paidOn', '2026-12-14');
  form.set('amount.advance', '500');
  expect(readRecordPaymentForm(form, '11111111-1111-4111-8111-111111111111')).toMatchObject({
    ok: true,
    body: {
      lines: [{ sourceKind: 'advance', amount: '500' }],
    },
  });
});

it('livePayoutTotal counts recorded and confirmed amounts only', () => {
  expect(
    livePayoutTotal([
      { status: 'recorded', amount: '10.25' },
      { status: 'confirmed', amount: '2.75' },
      { status: 'rejected', amount: '100.00' },
    ]),
  ).toBe('13.00');
});

/** Every `.ts` and `.tsx` source file under `dir`, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

it('W9 no payouts screen reloads the whole page', () => {
  const root = join(process.cwd(), 'src/app/(app)/payables');
  const files = [
    ...sources(join(root, 'payouts')),
    ...sources(join(root, 'payment-requests/[id]')),
  ];
  const names = files.map((file) => relative(root, file).replaceAll('\\', '/'));
  // The walk reached the screens, so the rule below is not vacuous.
  expect(names).toEqual(
    expect.arrayContaining(['payouts/_lib/model.ts', 'payment-requests/[id]/page.tsx']),
  );
  const reloading = files.filter((file) =>
    readFileSync(file, 'utf8').includes('window.location.reload'),
  );
  expect(reloading).toEqual([]);
});
