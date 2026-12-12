import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';

const mocks = vi.hoisted(() => ({ read: vi.fn(), can: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-payables-aging', () => ({ getPayablesAging: mocks.read }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve({}) }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(mocks.can) }));
vi.mock('@/lib/display-settings', () => ({
  getNumberSystems: () => Promise.resolve(DEFAULT_NUMBER_SYSTEMS),
}));
vi.mock('../_lib/report-filters', () => ({ ReportFilters: () => null }));
import Page from './page';

const id = '11111111-1111-4111-8111-111111111111';
const zero = {
  current: '0.00',
  d1_15: '0.00',
  d16_30: '0.00',
  d31_60: '0.00',
  d61_90: '0.00',
  d91_plus: '0.00',
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.can.mockReturnValue(true);
  mocks.read.mockResolvedValue({
    asOf: '2026-12-05',
    rows: [
      {
        vendor: { id, name: 'Himal Supplies' },
        currency: 'NPR',
        buckets: { ...zero, current: '100.00' },
        totalOpen: '999999.00',
        advances: '250.00',
        totalOpenNpr: '888888.00',
      },
    ],
    totalsNpr: { ...zero, current: '777777.00' },
  });
});
const render = async () => renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
it('W1 the page sits in the Payments hub and shows the server strings', async () => {
  const html = await render();
  expect(html).toContain('Payables aging');
  expect(html).toContain('Due for payment');
  expect(html).toContain(`/payables/vendors/${id}`);
  expect(html).toContain('9,99,999.00');
  expect(html).toContain('7,77,777.00');
});
it('W2 bucket columns use the receivables aging labels', async () => {
  const html = await render();
  for (const label of [
    'Current',
    '1-15 days',
    '16-30 days',
    '31-60 days',
    '61-90 days',
    'Over 90 days',
  ])
    expect(html).toContain(label);
});
it('W3 without ap.read nothing is fetched', async () => {
  mocks.can.mockReturnValue(false);
  expect(await render()).toContain('Your roles do not include payables aging');
  expect(mocks.read).not.toHaveBeenCalled();
});
