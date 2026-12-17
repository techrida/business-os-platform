import type { ReportListItem } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { textOf } from '@/test/api-fetch-stub';

import ReportsPage from './page';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  listReports: vi.fn(),
  listReportTiles: vi.fn(),
  getGrants: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api-reports', () => ({
  listReports: mocks.listReports,
  listReportTiles: mocks.listReportTiles,
}));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: (grants: ReadonlyMap<string, string>, permission: string) => grants.has(permission),
}));

function item(
  over: Partial<ReportListItem> & Pick<ReportListItem, 'key' | 'title'>,
): ReportListItem {
  return {
    definition: `${over.title} definition.`,
    group: 'commercial',
    groupHeading: 'Commercial',
    canExport: false,
    href: null,
    ...over,
  };
}

async function render(): Promise<string> {
  return renderToStaticMarkup(await ReportsPage());
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listReportTiles.mockResolvedValue([]);
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['finance'] });
  mocks.getGrants.mockResolvedValue(new Map());
});

describe('reports hub', () => {
  it('shows the empty state when no report is open to the person', async () => {
    mocks.listReports.mockResolvedValue([]);
    const text = textOf(await render());
    expect(text).toContain('You have no reports yet. Ask an administrator for access.');
  });

  it('shows group headings and cards', async () => {
    mocks.listReports.mockResolvedValue([
      item({ key: 'lost_deals', title: 'Lost deals', href: '/reports/lost-deals' }),
      item({
        key: 'receivables_aging',
        title: 'Receivables aging',
        group: 'billing',
        groupHeading: 'Billing',
        href: '/receivables/aging',
      }),
    ]);
    const html = await render();
    expect(html).toMatch(/<h2[^>]*>Commercial<\/h2>/);
    expect(html).toMatch(/<h2[^>]*>Billing<\/h2>/);
    expect(html).toMatch(/<a[^>]*href="\/reports\/lost-deals"[^>]*>Lost deals<\/a>/);
    expect(html).toMatch(/<a[^>]*href="\/receivables\/aging"[^>]*>Receivables aging<\/a>/);
  });
});

it('shows the tiles above the groups', async () => {
  mocks.listReports.mockResolvedValue([item({ key: 'pipeline', title: 'Pipeline' })]);
  mocks.listReportTiles.mockResolvedValue([
    {
      key: 'open_pipeline',
      label: 'Open pipeline',
      reportKey: 'pipeline',
      values: [{ currency: null, value: '0' }],
    },
    {
      key: 'invoiced_this_month',
      label: 'Invoiced this month',
      reportKey: 'invoiced_revenue',
      values: [{ currency: 'NPR', value: '12.00' }],
    },
  ]);
  const html = await render();
  expect(html).toContain('aria-label="Key figures"');
  for (const label of ['Open pipeline', 'Invoiced this month'])
    expect(html.indexOf(label)).toBeLessThan(html.indexOf('id="reports-commercial"'));
});
it('a tile failure leaves the hub working', async () => {
  mocks.listReports.mockResolvedValue([item({ key: 'pipeline', title: 'Pipeline' })]);
  mocks.listReportTiles.mockRejectedValue(new Error('offline'));
  const html = await render();
  expect(html).toContain('Commercial');
  expect(html).not.toContain('Key figures');
});
it('a role sees only its reports', async () => {
  mocks.listReports.mockResolvedValue([item({ key: 'pipeline', title: 'Pipeline' })]);
  mocks.listReportTiles.mockResolvedValue([
    {
      key: 'open_pipeline',
      label: 'Open pipeline',
      reportKey: 'pipeline',
      values: [{ currency: 'NPR', value: '10.00' }],
    },
  ]);
  const html = await render();
  expect(html).toContain('Pipeline');
  expect(html).toContain('Open pipeline');
  for (const label of ['Invoiced revenue', 'Collections', 'Project status', 'Invoiced this month'])
    expect(html).not.toContain(label);
});
