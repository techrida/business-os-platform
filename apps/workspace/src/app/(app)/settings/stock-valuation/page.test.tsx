import type { ReactElement } from 'react';

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';
import type { StockValuationDto } from '@bos/contracts';

const { requireSection, getPermissionCheck, getStockValuation } = vi.hoisted(() => ({
  requireSection: vi.fn(),
  getPermissionCheck: vi.fn(),
  getStockValuation: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('../guard', () => ({ requireSection }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck }));
vi.mock('@/lib/api-gl-stock-valuation', () => ({ getStockValuation }));
vi.mock('./start-stock-valuation-dialog', () => ({
  StartStockValuationDialog: () => <button>Set start date</button>,
}));

import StockValuationPage from './page';

const session = { id: 'session' } as Session;

const view = (overrides: Partial<StockValuationDto> = {}): StockValuationDto => ({
  startDate: null,
  available: false,
  categoriesMissingLinks: [],
  version: 1,
  ...overrides,
});

async function render(): Promise<string> {
  return renderToStaticMarkup((await StockValuationPage()) as ReactElement);
}

beforeEach(() => {
  requireSection.mockReset().mockResolvedValue(session);
  getPermissionCheck.mockReset().mockResolvedValue(() => true);
  getStockValuation.mockReset().mockResolvedValue(view());
});

describe('stock valuation settings page', () => {
  it('W2 shows the unavailable message and no start button', async () => {
    const html = await render();
    expect(html).toContain('Stock valuation');
    expect(html).toContain(
      'Stock valuation can start once receiving and billing are both in place.',
    );
    expect(html).not.toContain('Set start date');
  });

  it('W3 shows the start action when ready, missing links, and the fixed date state', async () => {
    getStockValuation.mockResolvedValueOnce(view({ available: true }));
    expect(await render()).toContain('Set start date');

    getStockValuation.mockResolvedValueOnce(
      view({
        available: true,
        categoriesMissingLinks: [{ ownerId: 'category-1', label: 'C2 Pipes' }],
      }),
    );
    const missing = await render();
    expect(missing).toContain('Item categories without an inventory account');
    expect(missing).toContain('C2 Pipes');
    expect(missing).not.toContain('Set start date');

    getStockValuation.mockResolvedValueOnce(view({ available: true, startDate: '2026-11-01' }));
    const started = await render();
    expect(started).toContain('Stock movements reach the books from 2026-11-01.');
    expect(started).not.toContain('Set start date');
  });
});
