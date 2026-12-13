import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { IntegrationCallDto, IntegrationConnectionDto } from '@bos/contracts';

import type { Session } from '@/lib/session';

// Settings > Integrations > Connections > one connection: the call log with its five ledger columns, the Failed tab,
// paging and Retry for a holder of integrations.connections.write.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/integrations/connections',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const getMe =
  vi.fn<(token: string) => Promise<{ permissions?: { permission: string; scope: string }[] }>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getMe: (session: { accessToken: string }) => getMe(session.accessToken),
}));
const api = vi.hoisted(() => ({
  listAdapters: vi.fn(),
  listConnections: vi.fn(),
  createConnection: vi.fn(),
  updateConnection: vi.fn(),
  testConnection: vi.fn(),
  listConnectionCalls: vi.fn(),
  retryCall: vi.fn(),
}));
vi.mock('@/lib/api-integrations', () => api);
vi.mock('../connection-forms', () => ({
  AddConnectionButton: () => null,
  TestConnectionButton: () => null,
  DisableConnectionButton: () => null,
  RetryCallButton: ({ label }: { label: string }) => (
    <button type="button" aria-label={`Retry ${label}`}>
      Retry
    </button>
  ),
}));

const { default: ConnectionCallsPage } = await import('./page');
const { ApiError } = await import('@/lib/api');

const CID = '11111111-1111-4111-8111-111111111111';
const LID = '33333333-3333-4333-8333-333333333333';
const LID2 = '55555555-5555-4555-8555-555555555555';
const UNKNOWN = '99999999-9999-4999-8999-999999999999';

const conn = (over: Partial<IntegrationConnectionDto> = {}): IntegrationConnectionDto => ({
  id: CID,
  adapterKey: 'echo',
  name: 'Echo test',
  config: {},
  hasCredentials: false,
  status: 'active',
  consecutiveFailures: 0,
  lastOkAt: '2026-12-04T06:00:00.000Z',
  lastError: null,
  version: 2,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-04T06:00:00.000Z',
  ...over,
});

const callRow = (over: Partial<IntegrationCallDto> = {}): IntegrationCallDto => ({
  id: LID,
  connectionId: CID,
  direction: 'out',
  operation: 'echo',
  status: 'dead',
  attempts: 5,
  maxAttempts: 5,
  nextAttemptAt: null,
  requestSummary: null,
  responseSummary: null,
  externalRef: null,
  error: 'Provider answered 503',
  createdAt: '2026-12-04T06:00:00.000Z',
  finishedAt: '2026-12-04T06:40:00.000Z',
  ...over,
});

const grants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});
const READ = 'integrations.connections.read';
const WRITE = 'integrations.connections.write';
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;

const render = async (id: string, params: Record<string, string> = {}) =>
  renderToStaticMarkup(
    (await ConnectionCallsPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve(params),
    })) as ReactElement,
  );
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replaceAll('&#x27;', "'");
const count = (html: string, needle: string) => html.split(needle).length - 1;

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue(session);
  api.listConnections.mockResolvedValue([conn()]);
  api.listConnectionCalls.mockResolvedValue({ items: [callRow()], total: 1 });
});

describe('the connection call log', () => {
  it('a malformed or unknown id is not found', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    const malformed = await render('abc').catch((e: unknown) => e);
    expect(malformed).toBeInstanceOf(Error);
    expect((malformed as Error).message).toBe('NOT_FOUND');
    expect(api.listConnections).not.toHaveBeenCalled();

    const unknown = await render(UNKNOWN).catch((e: unknown) => e);
    expect(unknown).toBeInstanceOf(Error);
    expect((unknown as Error).message).toBe('NOT_FOUND');
    expect(api.listConnectionCalls).not.toHaveBeenCalled();
  });

  it('shows the connection and its calls with the five ledger columns', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listConnectionCalls.mockResolvedValue({
      items: [
        callRow(),
        callRow({
          id: LID2,
          direction: 'in',
          status: 'queued',
          attempts: 1,
          error: 'timeout',
          nextAttemptAt: '2026-12-04T06:01:00.000Z',
          externalRef: 'evt_1',
        }),
      ],
      total: 2,
    });
    const html = await render(CID);
    const words = text(html);

    for (const header of ['Direction', 'Operation', 'Status', 'Tries', 'When']) {
      expect(html).toContain(`>${header}</th>`);
    }
    for (const part of [
      'Outgoing',
      'Incoming',
      'Failed',
      'Queued',
      '5 of 5',
      '1 of 5',
      'Next try',
      'Reference evt_1',
      'Provider answered 503',
    ]) {
      expect(words).toContain(part);
    }
  });

  it('pages with 25 rows and the Failed tab filters on dead', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listConnectionCalls.mockResolvedValue({ items: [callRow()], total: 40 });
    const html = await render(CID, { page: '2', status: 'dead' });

    expect(api.listConnectionCalls).toHaveBeenCalledExactlyOnceWith(session, CID, {
      limit: 25,
      offset: 25,
      status: 'dead',
    });
    expect(html).toContain('Call log pages');
  });

  it('offers Retry only on failed calls and only to a writer', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listConnectionCalls.mockResolvedValue({
      items: [
        callRow(),
        callRow({ id: LID2, status: 'succeeded', error: null }),
        callRow({ id: UNKNOWN, status: 'queued', error: null }),
      ],
      total: 3,
    });
    const writerHtml = await render(CID);
    expect(count(writerHtml, '>Retry</button>')).toBe(1);

    getMe.mockResolvedValue(grants(READ));
    const readerHtml = await render(CID);
    expect(count(readerHtml, '>Retry</button>')).toBe(0);
  });

  it('shows an error with Try again when connections cannot be read, and a message when calls cannot', async () => {
    getMe.mockResolvedValue(grants(READ, WRITE));
    api.listConnections.mockRejectedValue(new ApiError(500, 'x', {}));
    const listHtml = await render(CID);
    expect(text(listHtml)).toContain(
      'The platform API did not answer as expected. Try again in a moment.',
    );
    expect(text(listHtml)).toContain('Try again');

    api.listConnections.mockResolvedValue([conn()]);
    api.listConnectionCalls.mockRejectedValue(new ApiError(403, 'x', {}));
    const callsHtml = await render(CID);
    expect(text(callsHtml)).toContain("You don't have permission to view the call log.");
    expect(text(callsHtml)).not.toContain('No calls yet');
  });
});
