import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  IntegrationAdapterInfoDto,
  IntegrationCallDto,
  IntegrationConnectionDto,
} from '@bos/contracts';

import { ApiError, apiFetch } from './api';
import {
  createConnection,
  listAdapters,
  listConnectionCalls,
  listConnections,
  retryCall,
  testConnection,
  updateConnection,
} from './api-integrations';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const CID = '11111111-1111-4111-8111-111111111111';
const LID = '33333333-3333-4333-8333-333333333333';
const KEY = '22222222-2222-4222-8222-222222222222';
const session = { roles: ['founder'] } as Session;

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

const adapter: IntegrationAdapterInfoDto = {
  key: 'echo',
  operations: ['echo'],
  hasInbound: true,
  hasCredentials: true,
};

const reply = (body: unknown, status = 200) =>
  vi
    .mocked(apiFetch)
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

beforeEach(() => vi.clearAllMocks());

describe('integrations client', () => {
  it('lists adapters and connections from their items envelopes', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [adapter] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [conn()] })));

    expect(await listAdapters(session)).toEqual([adapter]);
    expect(await listConnections(session)).toEqual([conn()]);
    expect(apiFetch).toHaveBeenCalledWith(session, '/v1/integrations/adapters', undefined);
    expect(apiFetch).toHaveBeenCalledWith(session, '/v1/integrations/connections', undefined);
  });

  it('adds a connection with POST, the body with credentials, and the key', async () => {
    reply(conn({ status: 'draft' }), 201);
    const body = {
      adapterKey: 'echo',
      name: 'Echo test',
      config: {},
      credentials: { secret: 's' },
    };

    expect(await createConnection(session, body, KEY)).toEqual(conn({ status: 'draft' }));
    expect(apiFetch).toHaveBeenCalledOnce();
    const [, path, init] = vi.mocked(apiFetch).mock.calls[0]!;
    expect(path).toBe('/v1/integrations/connections');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('idempotency-key')).toBe(KEY);
    expect(init?.body).toBe(JSON.stringify(body));
  });

  it('tests with no key; disables with the key, version and status only', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, error: null, status: 'active' })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(conn({ status: 'disabled', version: 3 }))),
      );

    expect(await testConnection(session, CID)).toEqual({ ok: true, error: null, status: 'active' });
    expect(await updateConnection(session, CID, { version: 2, status: 'disabled' }, KEY)).toEqual(
      conn({ status: 'disabled', version: 3 }),
    );

    const [, testPath, testInit] = vi.mocked(apiFetch).mock.calls[0]!;
    expect(testPath).toBe('/v1/integrations/connections/' + CID + '/test');
    expect(testInit?.method).toBe('POST');
    expect(testInit?.body).toBeUndefined();
    expect(new Headers(testInit?.headers).get('idempotency-key')).toBeNull();

    const [, patchPath, patchInit] = vi.mocked(apiFetch).mock.calls[1]!;
    expect(patchPath).toBe('/v1/integrations/connections/' + CID);
    expect(patchInit?.method).toBe('PATCH');
    expect(new Headers(patchInit?.headers).get('idempotency-key')).toBe(KEY);
    expect(patchInit?.body).toBe(JSON.stringify({ version: 2, status: 'disabled' }));
  });

  it('reads one page of calls with limit, offset and status', async () => {
    reply({ items: [callRow()], total: 40 });

    const page = await listConnectionCalls(session, CID, {
      limit: 25,
      offset: 25,
      status: 'dead',
    });

    expect(page.total).toBe(40);
    expect(page.items).toEqual([callRow()]);
    expect(apiFetch).toHaveBeenCalledWith(
      session,
      '/v1/integrations/connections/' + CID + '/calls?limit=25&offset=25&status=dead',
      undefined,
    );
  });

  it('retries a call with the key, and fails with 502 on a drifting row', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(
        new Response(JSON.stringify(callRow({ status: 'queued', error: null }))),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: LID })));

    expect(await retryCall(session, LID, KEY)).toEqual(callRow({ status: 'queued', error: null }));

    const error = await retryCall(session, LID, KEY).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(502);

    const [, path, init] = vi.mocked(apiFetch).mock.calls[0]!;
    expect(path).toBe('/v1/integrations/calls/' + LID + '/retry');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('idempotency-key')).toBe(KEY);
  });
});
