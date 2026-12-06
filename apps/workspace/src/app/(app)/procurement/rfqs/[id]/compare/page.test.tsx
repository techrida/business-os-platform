// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import { comparisonView, RFQ_ID } from './_components/compare.fixture';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  getMe: () => Promise.reject(new Error('offline')),
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['procurement'], accessToken: 'tok' }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/procurement/rfqs',
  useSearchParams: () => new URLSearchParams(),
}));
const api = vi.hoisted(() => ({ getRfqComparison: vi.fn() }));
vi.mock('@/lib/api-rfq-comparison', () => api);
vi.mock('@/lib/display-settings', () => ({ getNumberSystems: () => Promise.resolve(undefined) }));

const { default: CompareLinesPage } = await import('./page');

const render = async () =>
  renderToStaticMarkup(await CompareLinesPage({ params: Promise.resolve({ id: RFQ_ID }) }));
const refusal = (status: number, code: string) =>
  new ApiError(status, `GET failed with ${status}`, {
    error: { code, message: 'refused', correlationId: 'corr-1' },
  });

beforeEach(() => {
  api.getRfqComparison.mockReset();
});

describe('compare lines page', () => {
  it('shows the heading, the way back and the comparison', async () => {
    api.getRfqComparison.mockResolvedValue(comparisonView);
    const host = document.createElement('div');
    host.innerHTML = await render();
    expect(host.querySelector('h1')?.textContent).toBe('Compare lines');
    const back = [...host.querySelectorAll('a')].find((a) => a.textContent === 'Back to the RFQ');
    expect(back?.getAttribute('href')).toBe(`/procurement/rfqs/${RFQ_ID}`);
    expect(host.querySelector('caption')?.textContent).toBe('Line comparison');
  });

  it('says there is nothing to compare yet', async () => {
    api.getRfqComparison.mockResolvedValue({
      rfqId: RFQ_ID,
      rfqNumber: 'RFQ-2082/83-00001',
      vendors: [],
      lines: [],
    });
    expect(await render()).toContain('No quotations to compare yet');
  });

  it('a missing RFQ is not found, a refused one says so', async () => {
    api.getRfqComparison.mockRejectedValue(refusal(404, 'not_found'));
    await expect(render()).rejects.toThrow('NOT_FOUND');
    api.getRfqComparison.mockRejectedValue(refusal(403, 'forbidden'));
    expect(await render()).toContain('Your roles do not include sourcing');
  });
});
