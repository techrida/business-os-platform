import type { ReportFilters, ReportResult } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import CommercialDashboardPage from './page';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getReport: vi.fn(),
  getGrants: vi.fn(),
  ownerFilterNames: vi.fn(),
  loadEnabledCurrencies: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api-reports', () => ({ getReport: mocks.getReport }));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: (grants: ReadonlyMap<string, string>, permission: string) => grants.has(permission),
}));
vi.mock('@/components/p2/crm/crm-api', () => ({ ownerFilterNames: mocks.ownerFilterNames }));
vi.mock('@/lib/enabled-currencies.server', () => ({
  loadEnabledCurrencies: mocks.loadEnabledCurrencies,
}));

const OWNER = '7d0f3c1e-1b2a-4c3d-8e4f-5a6b7c8d9e01';

function quotations(): ReportResult {
  return {
    key: 'quotations',
    title: 'Quotations',
    definition: 'Quotations by the status of their current version.',
    columns: [
      { key: 'group', label: 'Status', kind: 'text' },
      { key: 'currency', label: 'Currency', kind: 'text' },
      { key: 'count', label: 'Quotations', kind: 'number' },
      { key: 'total', label: 'Value', kind: 'money' },
    ],
    rows: [{ group: 'Sent', currency: 'NPR', count: 2, total: '300.00' }],
    series: [
      {
        key: 'count',
        label: 'Quotations',
        currency: null,
        points: [{ x: 'Sent', y: '2', href: '/quotations?status=sent' }],
      },
    ],
    rowCount: 1,
  };
}

function pipeline(): ReportResult {
  return {
    key: 'pipeline',
    title: 'Pipeline',
    definition: 'Open deals by stage or by owner.',
    columns: [
      { key: 'group', label: 'Owner', kind: 'text' },
      { key: 'currency', label: 'Currency', kind: 'text' },
      { key: 'count', label: 'Deals', kind: 'number' },
      { key: 'value', label: 'Value', kind: 'money' },
    ],
    rows: [{ group: 'Rich Moneyworth', currency: 'NPR', count: 1, value: '100.00' }],
    series: [
      {
        key: 'NPR',
        label: 'NPR',
        currency: 'NPR',
        points: [{ x: 'Rich Moneyworth', y: '100.00', href: `/opportunities?owner=${OWNER}` }],
      },
    ],
    rowCount: 1,
  };
}

function approvalAging(): ReportResult {
  return {
    key: 'approval_aging',
    title: 'Approvals waiting',
    definition: 'Approval requests still waiting for a decision.',
    columns: [
      { key: 'document', label: 'Document', kind: 'text' },
      { key: 'amountNpr', label: 'Amount (NPR)', kind: 'money' },
    ],
    rows: [{ document: 'MEMO-1', amountNpr: '100.00', currency: 'NPR' }],
    series: [
      {
        key: 'count',
        label: 'Requests',
        currency: null,
        points: [{ x: 'Under 24 hours', y: '1', href: null }],
      },
    ],
    rowCount: 1,
  };
}

function expiring(): ReportResult {
  return {
    key: 'quotations_expiring',
    title: 'Quotations expiring',
    definition: 'Approved or sent quotations whose validity ends soon.',
    columns: [
      { key: 'number', label: 'Quotation', kind: 'text' },
      { key: 'total', label: 'Total', kind: 'money' },
    ],
    rows: [{ number: 'QT-1', total: '100.00', currency: 'NPR' }],
    series: [
      {
        key: 'count',
        label: 'Quotations',
        currency: null,
        points: [{ x: 'Next 7 days', y: '1', href: null }],
      },
    ],
    rowCount: 1,
  };
}
async function render(params: Record<string, string>): Promise<string> {
  return renderToStaticMarkup(
    await CommercialDashboardPage({ searchParams: Promise.resolve(params) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['management'] });
  mocks.getGrants.mockResolvedValue(new Map([['reports.commercial.read', 'all']]));
  mocks.ownerFilterNames.mockResolvedValue(new Map([[OWNER, 'Rich Moneyworth']]));
  mocks.loadEnabledCurrencies.mockResolvedValue(['NPR', 'USD']);
  mocks.getReport.mockImplementation((_session: unknown, key: string) => {
    if (key === 'pipeline') return Promise.resolve(pipeline());
    if (key === 'approval_aging') return Promise.resolve(approvalAging());
    if (key === 'quotations_expiring') return Promise.resolve(expiring());
    return Promise.resolve(quotations());
  });
});

describe('commercial dashboard', () => {
  it('asks the API with the filters and the grouping', async () => {
    await render({ owner: OWNER, pipelineBy: 'owner' });
    const calls = mocks.getReport.mock.calls.map(([, key, filters]) => [key, filters]) as [
      string,
      ReportFilters,
    ][];
    expect(calls).toEqual(
      expect.arrayContaining([
        ['pipeline', { owner: OWNER, groupBy: 'owner' }],
        ['quotations', { owner: OWNER, groupBy: 'status' }],
      ]),
    );
    expect(calls).toHaveLength(4);
  });

  it('one failed section does not hide the other', async () => {
    mocks.getReport.mockImplementation((_session: unknown, key: string) =>
      key === 'pipeline'
        ? Promise.reject(new ApiError(500, 'GET /v1/reports/pipeline failed with 500', null))
        : Promise.resolve(quotations()),
    );
    const html = await render({});
    const at = html.indexOf('>Quotations</h2>');
    expect(at).toBeGreaterThan(0);
    const [pipelinePart, quotationsPart] = [html.slice(0, at), html.slice(at)];
    expect(pipelinePart).toContain('>Pipeline</h2>');
    expect(pipelinePart).toContain('role="alert"');
    expect(pipelinePart).toContain('Pipeline could not be loaded');
    expect(quotationsPart).not.toContain('role="alert"');
    expect(quotationsPart).toMatch(/<table[\s\S]*Sent[\s\S]*<\/table>/);
  });

  it('asks for the four sections with their filters', async () => {
    const html = await render({ owner: OWNER, expiringWithin: 'd7' });
    const calls = mocks.getReport.mock.calls.map(([, key, filters]): [string, unknown] => {
      const value: unknown = filters;
      return [String(key), value];
    });
    expect(calls).toEqual(
      expect.arrayContaining([
        ['approval_aging', { owner: OWNER }],
        ['quotations_expiring', { owner: OWNER, groupBy: 'd7' }],
      ]),
    );
    expect(html).toContain('>Approvals waiting</h2>');
    expect(html).toContain('>Quotations expiring</h2>');
  });

  it('Export CSV shows only for holders of reports.export', async () => {
    mocks.getGrants.mockResolvedValue(
      new Map([
        ['reports.commercial.read', 'all'],
        ['reports.export', 'all'],
      ]),
    );
    let html = await render({});
    expect(html.match(/Export CSV/g) ?? []).toHaveLength(4);
    expect(html).toContain('href="/reports/export/approval_aging"');

    mocks.getGrants.mockResolvedValue(new Map([['reports.commercial.read', 'all']]));
    html = await render({});
    expect(html).not.toContain('Export CSV');
  });
});
