import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ read: vi.fn(), can: vi.fn() }));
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
it('a denied reader gets a useful page and no statement fetch', async () => {
  mocks.can.mockReturnValue(false);
  const html = renderToStaticMarkup(
    await Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }),
  );
  expect(html).toContain('Your roles do not include payables aging');
  expect(mocks.read).not.toHaveBeenCalled();
});
