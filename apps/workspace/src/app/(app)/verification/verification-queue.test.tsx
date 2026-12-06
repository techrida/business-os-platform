import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  listVerificationCasePage: vi.fn(),
  getCustomer: vi.fn(),
  requireStaffSession: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/components/p2/customers/api', () => ({
  listVerificationCasePage: mocks.listVerificationCasePage,
  getCustomer: mocks.getCustomer,
}));
// The filter bar is a client component that needs the app router; it has its own test.
vi.mock('./verification-filters', () => ({ VerificationFilters: () => null }));

import type { Session } from '@/lib/session';

import { renderVerificationQueue, type VerificationQueueOptions } from './verification-queue';

const session = { accessToken: 't', roles: [] } as unknown as Session;
const VENDORS: VerificationQueueOptions = {
  basePath: '/vendors/verification',
  partyKind: 'vendor',
};

const render = async (
  params: Record<string, string | string[]>,
  options: VerificationQueueOptions,
) => renderToStaticMarkup(await renderVerificationQueue(session, params, options));
const hrefOf = (html: string, text: string) =>
  html.match(new RegExp(`<a[^>]*href="([^"]+)"[^>]*>${text}</a>`))?.[1]?.replaceAll('&amp;', '&');
const query = () => mocks.listVerificationCasePage.mock.calls[0]?.[1] as Record<string, unknown>;

beforeEach(() => {
  mocks.listVerificationCasePage.mockReset().mockResolvedValue({ items: [], total: 0 });
});

it('asks only for the party kind it is given', async () => {
  await render({}, VENDORS);
  expect(mocks.listVerificationCasePage).toHaveBeenCalledWith(
    session,
    expect.objectContaining({ partyKind: ['vendor'], status: ['submitted'] }),
  );
});

it('keeps its links on the page it is drawn on', async () => {
  const html = await render({}, VENDORS);
  expect(hrefOf(html, 'Show all cases')).toBe('/vendors/verification?status=all');
});

it('names the kind of party in the empty text', async () => {
  expect(await render({ status: 'all' }, VENDORS)).toContain(
    'A vendor appears here when their documents are submitted for verification.',
  );
  expect(
    await render({ status: 'all' }, { basePath: '/customers/verification', partyKind: 'customer' }),
  ).toContain('A customer appears here when their documents are submitted for verification.');
});

it('sends no party kind when none is given', async () => {
  await render({}, { basePath: '/verification' });
  expect(query()).not.toHaveProperty('partyKind');
});
