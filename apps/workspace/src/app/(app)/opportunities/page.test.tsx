// @vitest-environment jsdom
import { OPPORTUNITY_SORT_KEYS, OpportunityDtoSchema, type OpportunityDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import OpportunitiesPage from './page';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  listOpportunitiesPage: vi.fn(),
  ownerFilterNames: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/display-settings', () => ({ getNumberSystems: vi.fn(() => Promise.resolve({})) }));
vi.mock('@/components/p2/crm/crm-api', () => ({ ownerFilterNames: mocks.ownerFilterNames }));
vi.mock('@/components/p2/crm/opportunities-api', () => ({
  listOpportunitiesPage: mocks.listOpportunitiesPage,
}));
vi.mock('@/components/p2/crm/board', () => ({ Board: () => null }));
vi.mock('./actions', () => ({ moveOpportunityStageAction: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/opportunities',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const OPPORTUNITY: OpportunityDto = OpportunityDtoSchema.parse({
  id: '11111111-1111-4111-8111-111111111111',
  number: 'DEAL-2026-0001',
  name: 'Bridge works',
  customerId: '33333333-3333-4333-8333-333333333333',
  contactId: null,
  leadId: null,
  ownerUserId: null,
  ownerName: null,
  stage: 'qualified',
  stageReason: null,
  lostReason: null,
  stageNote: null,
  value: '1000.00',
  currency: 'NPR',
  probability: 50,
  expectedClose: '2026-12-31',
  wonQuotationVersionId: null,
  version: 1,
  createdAt: '2026-11-08T05:45:00.000Z',
  updatedAt: '2026-11-08T05:45:00.000Z',
});

async function render(search: Record<string, string | string[]> = {}): Promise<Document> {
  const html = renderToStaticMarkup(
    await OpportunitiesPage({ searchParams: Promise.resolve(search) }),
  );
  return new DOMParser().parseFromString(html, 'text/html');
}

beforeEach(() => {
  mocks.requireStaffSession.mockReset().mockResolvedValue({ accessToken: 'tok', roles: ['sales'] });
  mocks.listOpportunitiesPage.mockReset().mockResolvedValue({ items: [OPPORTUNITY], total: 1 });
  mocks.ownerFilterNames.mockReset().mockResolvedValue(new Map());
});

describe('opportunities list sorting', () => {
  it('forwards a valid sort and direction, marks the active header and resets the page', async () => {
    const doc = await render({
      sort: 'value',
      dir: 'desc',
      stage: 'qualified',
      page: '2',
    });
    expect(mocks.listOpportunitiesPage.mock.calls[0]?.[1]).toMatchObject({
      stage: ['qualified'],
      sort: 'value',
      dir: 'desc',
      limit: 25,
      offset: 25,
    });
    expect(doc.querySelector('th[aria-sort="descending"]')).not.toBeNull();
    const links = [...doc.querySelectorAll('thead a')].map((a) => a.getAttribute('href') ?? '');
    const sortLink = links.find((href) => href.includes('sort=stage&dir=asc')) ?? '';
    expect(sortLink).toContain('stage=qualified');
    expect(sortLink).not.toContain('page=2');
  });

  it('ignores sort keys and directions outside the allowlist', async () => {
    await render({ sort: 'bogus', dir: 'up' });
    const filter = mocks.listOpportunitiesPage.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(filter).not.toHaveProperty('sort');
    expect(filter).not.toHaveProperty('dir');
    expect(OPPORTUNITY_SORT_KEYS).toContain('value');
  });
});
