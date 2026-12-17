import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';

vi.mock('server-only', () => ({}));
const permissions = vi.hoisted(() => new Set(['fx.revalue', 'gl.report.read']));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn().mockResolvedValue({ roles: ['finance'] }),
}));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: vi
    .fn()
    .mockResolvedValue((permission: string) => permissions.has(permission)),
}));
const api = vi.hoisted(() => ({ listFxRevaluations: vi.fn(), listFiscalYears: vi.fn() }));
vi.mock('@/lib/api-fx', () => ({ listFxRevaluations: api.listFxRevaluations }));
vi.mock('@/lib/api-gl-periods', () => ({ listFiscalYears: api.listFiscalYears }));
vi.mock('@/lib/display-settings', () => ({
  getNumberSystems: () => Promise.resolve(DEFAULT_NUMBER_SYSTEMS),
}));

const { default: RevaluationPage } = await import('./page');

const run = {
  id: '22222222-2222-4222-8222-222222222222',
  fiscalPeriodId: '11111111-1111-4111-8111-111111111111',
  asOfDate: '2026-08-16',
  rates: [],
  status: 'draft',
  approvalRequestId: null,
  preparedBy: '33333333-3333-4333-8333-333333333333',
  postedAt: null,
  reversedAt: null,
  totalGainNpr: '2500.00',
  totalLossNpr: '1250.00',
  version: 1,
  createdAt: '2026-08-17T00:00:00.000Z',
  updatedAt: '2026-08-17T00:00:00.000Z',
  periodName: '2083/04',
};

describe('revaluation list page', () => {
  it('W3 offers ended periods, shows run totals, and keeps the run form out of native validation', async () => {
    api.listFxRevaluations.mockResolvedValue({ items: [run], total: 1 });
    api.listFiscalYears.mockResolvedValue([
      {
        id: run.fiscalPeriodId,
        label: '2083/84',
        startDate: '2026-07-17',
        endDate: '2027-07-16',
        periods: [
          { id: run.fiscalPeriodId, name: '2083/04', endDate: '2026-08-16', status: 'open' },
        ],
      },
    ]);

    const html = renderToStaticMarkup(
      (await RevaluationPage({ searchParams: Promise.resolve({}) })) as ReactElement,
    );

    expect(html).toContain('Revaluation');
    expect(html).toContain('2083/04');
    expect(html).toContain('2,500.00');
    expect(html).toContain('1,250.00');
    expect(html).toContain('Run');
    expect(html).toMatch(/<form[^>]*novalidate/i);
  });

  it('shows the empty list and no period action for a report-only reader', async () => {
    permissions.delete('fx.revalue');
    api.listFxRevaluations.mockResolvedValue({ items: [], total: 0 });

    const html = renderToStaticMarkup(
      (await RevaluationPage({ searchParams: Promise.resolve({}) })) as ReactElement,
    );

    expect(html).toContain('No revaluation yet.');
    expect(html).not.toContain('Prepare a revaluation');
    permissions.add('fx.revalue');
  });
});
