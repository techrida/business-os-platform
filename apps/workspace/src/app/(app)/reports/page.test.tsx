import type { ReportListItem, ReportTileDto } from '@bos/contracts';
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

function tile(key: string, label: string, reportKey: string, value: string): ReportTileDto {
  return { key, label, reportKey, values: [{ currency: null, value }] };
}

async function render(): Promise<string> {
  return renderToStaticMarkup(await ReportsPage());
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['finance'] });
  mocks.getGrants.mockResolvedValue(new Map());
  mocks.listReportTiles.mockResolvedValue([]);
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

  it('shows the tiles above the groups', async () => {
    mocks.listReports.mockResolvedValue([item({ key: 'pipeline', title: 'Pipeline' })]);
    mocks.listReportTiles.mockResolvedValue([
      tile('open_pipeline', 'Open pipeline', 'pipeline', '7'),
      tile('invoiced_this_month', 'Invoiced this month', 'invoiced_revenue', '125000.00'),
    ]);
    const html = await render();
    expect(html).toContain('aria-label="Key figures"');
    expect(html.indexOf('Open pipeline')).toBeLessThan(html.indexOf('>Commercial<'));
    expect(html.indexOf('Invoiced this month')).toBeLessThan(html.indexOf('>Commercial<'));
  });

  it('a tile failure leaves the hub working', async () => {
    mocks.listReports.mockResolvedValue([item({ key: 'pipeline', title: 'Pipeline' })]);
    mocks.listReportTiles.mockRejectedValue(new Error('503'));
    const html = await render();
    expect(html).toMatch(/<h2[^>]*>Commercial<\/h2>/);
    expect(html).not.toContain('Key figures');
  });

  it('a role sees only its reports', async () => {
    mocks.listReports.mockResolvedValue([item({ key: 'pipeline', title: 'Pipeline' })]);
    mocks.listReportTiles.mockResolvedValue([
      tile('open_pipeline', 'Open pipeline', 'pipeline', '7'),
    ]);
    const html = await render();
    expect(html).toContain('Pipeline');
    expect(html).toContain('Open pipeline');
    expect(html).not.toContain('Invoiced revenue');
    expect(html).not.toContain('Collections');
    expect(html).not.toContain('Project status');
    expect(html).not.toContain('Invoiced this month');
  });
});
