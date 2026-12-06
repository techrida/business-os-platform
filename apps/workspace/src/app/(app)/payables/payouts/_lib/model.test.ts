import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { PAYOUT_STATUSES } from '@bos/contracts';
import { expect, it } from 'vitest';

import { PAYOUT_STATUS } from './model';

it('W1 every payout status has its badge text', () => {
  expect(PAYOUT_STATUSES.map((status) => PAYOUT_STATUS[status]?.text)).toEqual([
    'Recorded',
    'Confirmed',
    'Rejected',
    'Withdrawn',
    'Reversed',
  ]);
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
