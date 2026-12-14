import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ getFxRevaluation: vi.fn() }));
vi.mock('@/lib/api-fx', () => ({ getFxRevaluation: api.getFxRevaluation }));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn().mockResolvedValue({ roles: ['finance'] }),
}));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: vi.fn().mockResolvedValue(() => true),
}));
vi.mock('@/lib/display-settings', () => ({
  getNumberSystems: () => Promise.resolve(DEFAULT_NUMBER_SYSTEMS),
}));
vi.mock('@/lib/record-approval.server', () => ({
  loadRecordApproval: vi.fn().mockResolvedValue({ approval: null, canDecide: false }),
}));

const { default: RevaluationDetailPage } = await import('./page');

const base = {
  id: '22222222-2222-4222-8222-222222222222',
  fiscalPeriodId: '11111111-1111-4111-8111-111111111111',
  asOfDate: '2026-08-16',
  rates: [{ currency: 'USD', rateNpr: '135.5', fxRateId: '33333333-3333-4333-8333-333333333333' }],
  status: 'draft',
  approvalRequestId: null,
  preparedBy: '44444444-4444-4444-8444-444444444444',
  postedAt: null,
  reversedAt: null,
  totalGainNpr: '2500.00',
  totalLossNpr: '1250.00',
  version: 1,
  createdAt: '2026-08-17T00:00:00.000Z',
  updatedAt: '2026-08-17T00:00:00.000Z',
  periodName: '2083/04',
  lines: [
    {
      id: '55555555-5555-4555-8555-555555555555',
      runId: '22222222-2222-4222-8222-222222222222',
      openItemId: '66666666-6666-4666-8666-666666666666',
      bankAccountId: null,
      currency: 'USD',
      openAmount: '1000.00',
      carryingNpr: '133000.00',
      revaluedNpr: '135500.00',
      differenceNpr: '2500.00',
      createdAt: '2026-08-17T00:00:00.000Z',
      label: 'INV-1 · 2026-08-01',
      side: 'receivable',
    },
  ],
};

describe('revaluation detail page', () => {
  it('W4 shows line columns and Submit for a draft', async () => {
    api.getFxRevaluation.mockResolvedValue(base);
    const html = renderToStaticMarkup(
      (await RevaluationDetailPage({
        params: Promise.resolve({ id: base.id }),
      })) as ReactElement,
    );

    for (const label of [
      'Item',
      'Side',
      'Currency',
      'Open amount',
      'Carrying NPR',
      'At period-end rate',
      'Difference',
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('Submit');
    expect(html).toContain('INV-1');
    expect(html).toMatch(/<form[^>]*novalidate/i);
  });

  it('shows the reversal note after approval and offers no further Submit', async () => {
    api.getFxRevaluation.mockResolvedValue({
      ...base,
      status: 'reversed',
      postedAt: '2026-08-16T00:00:00.000Z',
    });
    const html = renderToStaticMarkup(
      (await RevaluationDetailPage({
        params: Promise.resolve({ id: base.id }),
      })) as ReactElement,
    );

    expect(html).toContain('Posted on 2026-08-16 and reversed on the first day of the next month.');
    expect(html).not.toContain('>Submit<');
  });
});
