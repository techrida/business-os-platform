import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ routeSession: vi.fn() }));

vi.mock('@/lib/bff', () => ({
  routeSession: mocks.routeSession,
  jsonResponse: (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { 'cache-control': 'no-store' } }),
}));

const { GET } = await import('./route');

const fetchMock = vi.fn<typeof fetch>();
const guide = {
  slug: 'workspace/crm/leads/create-a-lead',
  title: 'How to create a new lead',
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.routeSession.mockResolvedValue({ orgKind: 'staff' });
  vi.stubGlobal('fetch', fetchMock);
  process.env.DOCS_INTERNAL_URL = 'http://docs:3005';
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.DOCS_INTERNAL_URL;
});

describe('GET /api/docs-guide (workspace proxy)', () => {
  it('proxies to apps/docs with the workspace app and returns guides', async () => {
    fetchMock.mockResolvedValue(Response.json({ guides: [guide] }));
    const response = await GET(
      new Request('http://app.localhost/api/docs-guide?route=/leads&view=board'),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ guides: [guide] });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://docs:3005/api/docs-guide?app=workspace&route=%2Fleads&view=board',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
  });

  it('trims a trailing slash on DOCS_INTERNAL_URL and omits an empty view', async () => {
    process.env.DOCS_INTERNAL_URL = 'http://docs:3005/';
    fetchMock.mockResolvedValue(Response.json({ guides: [] }));
    await GET(new Request('http://app.localhost/api/docs-guide?route=/leads&view='));
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://docs:3005/api/docs-guide?app=workspace&route=%2Fleads',
    );
  });

  it('returns the routeSession response when unauthenticated', async () => {
    mocks.routeSession.mockResolvedValue(
      Response.json({ error: { message: 'Sign in to continue.' } }, { status: 401 }),
    );
    const response = await GET(new Request('http://app.localhost/api/docs-guide?route=/leads'));
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    'http://app.localhost/api/docs-guide',
    'http://app.localhost/api/docs-guide?route=leads',
    'http://app.localhost/api/docs-guide?route=',
  ])('rejects an invalid route with 400: %s', async (url) => {
    const response = await GET(new Request(url));
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['unset', undefined],
    ['invalid', 'not a url'],
    ['wrong protocol', 'ftp://docs:3005'],
  ])('degrades to an empty guide list when DOCS_INTERNAL_URL is %s', async (_label, value) => {
    if (value === undefined) delete process.env.DOCS_INTERNAL_URL;
    else process.env.DOCS_INTERNAL_URL = value;
    const response = await GET(new Request('http://app.localhost/api/docs-guide?route=/leads'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ guides: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('degrades to empty guides on upstream errors, timeouts and malformed JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('down', { status: 503 }));
    expect(
      await (await GET(new Request('http://app.localhost/api/docs-guide?route=/leads'))).json(),
    ).toEqual({ guides: [] });

    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED secret-internal-host'));
    const networkResponse = await GET(
      new Request('http://app.localhost/api/docs-guide?route=/leads'),
    );
    expect(networkResponse.status).toBe(200);
    const networkText = await networkResponse.text();
    expect(networkText).toBe('{"guides":[]}');
    expect(networkText).not.toContain('secret-internal-host');

    fetchMock.mockResolvedValueOnce(new Response('not-json', { status: 200 }));
    expect(
      await (await GET(new Request('http://app.localhost/api/docs-guide?route=/leads'))).json(),
    ).toEqual({ guides: [] });

    fetchMock.mockResolvedValueOnce(Response.json({ guides: 'nope' }));
    expect(
      await (await GET(new Request('http://app.localhost/api/docs-guide?route=/leads'))).json(),
    ).toEqual({ guides: [] });
  });
});
