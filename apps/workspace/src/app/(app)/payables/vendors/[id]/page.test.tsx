import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { getVendorStatement } from '@/lib/api-payables-aging';

const mocks = vi.hoisted(() => ({ read: vi.fn<typeof getVendorStatement>(), can: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({}) }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(mocks.can) }));
vi.mock('@/lib/display-settings', () => ({
  getNumberSystems: () => Promise.resolve(DEFAULT_NUMBER_SYSTEMS),
}));
vi.mock('@/lib/api-payables-aging', () => ({ getVendorStatement: mocks.read }));
vi.mock('../../_lib/report-filters', () => ({ ReportFilters: () => null }));
import Page from './page';
const id = '11111111-1111-4111-8111-111111111111';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T06:00:00.000Z'));
  vi.clearAllMocks();
  mocks.can.mockReturnValue(true);
  mocks.read.mockResolvedValue([
    {
      vendor: { id, name: 'Vendor' },
      from: '2026-11-01',
      to: '2026-12-05',
      currency: 'NPR',
      opening: '1000.00',
      closing: '600.00',
      advanceBalance: '200.00',
      lines: [
        {
          date: '2026-11-05',
          kind: 'payment',
          number: 'P1',
          debit: '400.00',
          credit: '0.00',
          balance: '600.00',
        },
      ],
    },
  ]);
});
afterEach(() => {
  vi.useRealTimers();
});
const readPeriod = async (search: Record<string, string | string[]>) => {
  await Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve(search) });
  return mocks.read.mock.calls.at(-1)?.[2];
};
it('W6 the statement shows opening, lines, closing and advance balance per currency', async () => {
  const html = renderToStaticMarkup(
    await Page({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({ from: '2026-11-01', to: '2026-12-05' }),
    }),
  );
  for (const label of [
    'Statement in NPR',
    'Opening balance',
    'Closing balance',
    'Advance balance',
    'Payment',
    '400.00',
    '600.00',
    '200.00',
  ])
    expect(html).toContain(label);
});
it('keeps a changed start date and takes the end date from the Kathmandu default', async () => {
  expect(await readPeriod({ from: '2026-11-01' })).toEqual({
    from: '2026-11-01',
    to: '2026-12-05',
  });
});
it('keeps a changed end date and takes the start date from the Kathmandu default', async () => {
  expect(await readPeriod({ to: '2026-11-30' })).toEqual({
    from: '2026-09-06',
    to: '2026-11-30',
  });
});
it('drops an impossible date and keeps the other bound', async () => {
  expect(await readPeriod({ from: '2026-02-30', to: '2026-11-30' })).toEqual({
    from: '2026-09-06',
    to: '2026-11-30',
  });
  expect(await readPeriod({ from: '2026-11-01', to: '2026-04-31' })).toEqual({
    from: '2026-11-01',
    to: '2026-12-05',
  });
});
it('a reversed effective range falls back to the default period', async () => {
  expect(await readPeriod({ from: '2026-12-01', to: '2026-11-01' })).toEqual({
    from: '2026-09-06',
    to: '2026-12-05',
  });
});
it('accepts a real leap day', async () => {
  expect(await readPeriod({ from: '2028-02-29', to: '2028-03-01' })).toEqual({
    from: '2028-02-29',
    to: '2028-03-01',
  });
});
it('a denied reader gets a useful page and no statement fetch', async () => {
  mocks.can.mockReturnValue(false);
  const html = renderToStaticMarkup(
    await Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }),
  );
  expect(html).toContain('Your roles do not include payables aging');
  expect(mocks.read).not.toHaveBeenCalled();
});
