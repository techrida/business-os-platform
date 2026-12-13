import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));

const api = vi.hoisted(() => ({ getBuyingDesk: vi.fn() }));
vi.mock('@/lib/api-procurement-reports', () => ({ getBuyingDesk: api.getBuyingDesk }));

const { BuyingDeskCard } = await import('./buying-desk-card');
const { SUPPLY_OVERVIEW_CARDS } = await import('@/app/(app)/_overview/supply');

const session = { roles: ['procurement'] } as unknown as Session;
const canSeeReports = (permission: string) => permission === 'procurement.report.read';
const props = { session, can: canSeeReports };
const desk = {
  prsAwaitingSourcing: 3,
  rfqsClosingSoon: 1,
  posAwaitingReceipt: 4,
  emergencyReviewsDue: 2,
};

beforeEach(() => vi.clearAllMocks());

describe('Buying desk card', () => {
  it('shows the four counts and the reports link', async () => {
    api.getBuyingDesk.mockResolvedValue(desk);
    const html = renderToStaticMarkup(<>{await BuyingDeskCard(props)}</>);
    expect(html).toMatch(/<h2[^>]*>Buying desk<\/h2>/);
    expect(html).toMatch(/Requests awaiting sourcing<\/dt><dd[^>]*>3</);
    expect(html).toMatch(/RFQs closing in 3 days<\/dt><dd[^>]*>1</);
    expect(html).toMatch(/Orders awaiting receipt<\/dt><dd[^>]*>4</);
    expect(html).toMatch(/Emergency reviews due<\/dt><dd[^>]*>2</);
    expect(html).toMatch(/<a[^>]*href="\/procurement\/reports"[^>]*>Procurement reports<\/a>/);
    expect(api.getBuyingDesk).toHaveBeenCalledWith(session);
  });

  it('hides the reports link without the report grant', async () => {
    api.getBuyingDesk.mockResolvedValue(desk);
    const html = renderToStaticMarkup(<>{await BuyingDeskCard({ ...props, can: () => false })}</>);
    expect(html).toMatch(/<h2[^>]*>Buying desk<\/h2>/);
    expect(html).not.toContain('href="/procurement/reports"');
    expect(html).not.toContain('Procurement reports');
  });

  it('is registered for the your-day slot under the request grant', () => {
    expect(SUPPLY_OVERVIEW_CARDS).toContainEqual({
      id: 'supply.buying-desk',
      slot: 'your-day',
      order: 40,
      permission: 'procurement.pr.read',
      Card: BuyingDeskCard,
    });
  });
});

describe('Buying desk read failure', () => {
  it('hides itself when the read fails', async () => {
    api.getBuyingDesk.mockRejectedValue(new Error('unavailable'));
    expect(await BuyingDeskCard(props)).toBeNull();
  });
});
