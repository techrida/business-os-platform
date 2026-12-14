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
