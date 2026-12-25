import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ routeSession: vi.fn() }));

vi.mock('@/lib/bff', () => ({
  routeSession: mocks.routeSession,
  jsonResponse: (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { 'cache-control': 'no-store' } }),
}));

const { GET, HEAD, validateMediaPathSegments } = await import('./route');

const fetchMock = vi.fn<typeof fetch>();
const context = (path: string[]) => ({ params: Promise.resolve({ path }) });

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

describe('validateMediaPathSegments', () => {
  it('accepts safe nested media keys, including safely encoded characters', () => {
    expect(
      validateMediaPathSegments(['workspace', 'crm', 'leads', 'create-a-lead', 'open-leads.webp']),
    ).toBe('workspace/crm/leads/create-a-lead/open-leads.webp');
    expect(validateMediaPathSegments(['a.b', 'demo%2Dclip.webm'])).toBe('a.b/demo-clip.webm');
  });

  it.each([
    ['empty list', []],
    ['empty segment', ['workspace', '']],
    ['parent traversal', ['workspace', '..', 'secret.webp']],
    ['encoded parent traversal', ['workspace', '%2e%2e', 'secret.webp']],
    ['double-encoded traversal', ['workspace', '%252e%252e', 'secret.webp']],
    ['encoded slash traversal', ['%2e%2e%2fsecret']],
    ['backslash', ['workspace\\secret.webp']],
    ['encoded backslash', ['..%5csecret']],
    ['null byte', ['workspace/demo\0.webm']],
    ['encoded null byte', ['workspace%00demo.webm']],
    ['leading dot', ['.env']],
    ['encoded dot', ['%2e']],
    ['dot file', ['workspace', '.hidden']],
    ['malformed percent encoding', ['workspace%ZZ']],
    ['question mark', ['workspace', 'demo.webm?x=1']],
    ['leading dash', ['-secret.webp']],
  ])('rejects %s', (_label, segments) => {
    expect(validateMediaPathSegments(segments)).toBeNull();
  });
});

describe('GET /api/docs-media/[...path] (workspace proxy)', () => {
  it('proxies a safe media path, forwards Range and returns 206 headers', async () => {
    fetchMock.mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 206,
        headers: {
          'content-type': 'video/webm; charset=binary',
          'content-range': 'bytes 0-2/10',
          'content-length': '3',
          'accept-ranges': 'bytes',
          'cache-control': 'public, max-age=31536000, immutable',
        },
      }),
    );
    const response = await GET(
      new Request('http://app.localhost/api/docs-media/workspace/demo.webm', {
        headers: { range: 'bytes=0-2' },
      }),
      context(['workspace', 'demo.webm']),
    );
    expect(response.status).toBe(206);
    expect(response.headers.get('content-type')).toBe('video/webm');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-range')).toBe('bytes 0-2/10');
    expect(response.headers.get('content-length')).toBe('3');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('cache-control')).toBe('private, max-age=300');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://docs:3005/api/docs-media/workspace/demo.webm');
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(new Headers(init?.headers).get('range')).toBe('bytes=0-2');
  });

  it('adds the SVG content-security policy and nosniff', async () => {
    fetchMock.mockResolvedValue(
      new Response('<svg></svg>', {
        status: 200,
        headers: { 'content-type': 'image/svg+xml' },
      }),
    );
    const response = await GET(
      new Request('http://app.localhost/api/docs-media/workspace/diagram.svg'),
      context(['workspace', 'diagram.svg']),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'",
    );
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('answers HEAD without a body', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 200, headers: { 'content-type': 'image/webp' } }),
    );
    const response = await HEAD(
      new Request('http://app.localhost/api/docs-media/workspace/shot.webp', {
        method: 'HEAD',
      }),
      context(['workspace', 'shot.webp']),
    );
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'HEAD' });
  });

  it('ignores an unsafe Range header instead of forwarding it', async () => {
    fetchMock.mockResolvedValue(
      new Response(new Uint8Array([1]), {
        status: 200,
        headers: { 'content-type': 'video/webm' },
      }),
    );
    await GET(
      new Request('http://app.localhost/api/docs-media/workspace/demo.webm', {
        headers: { range: 'bytes=0-1, 4-5' },
      }),
      context(['workspace', 'demo.webm']),
    );
    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('range')).toBeNull();
  });

  it('rejects invalid media paths with 400 before calling upstream', async () => {
    const response = await GET(
      new Request('http://app.localhost/api/docs-media/%2e%2e/secret.webp'),
      context(['%2e%2e', 'secret.webp']),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 404 when DOCS_INTERNAL_URL is unset or invalid', async () => {
    delete process.env.DOCS_INTERNAL_URL;
    expect(
      (
        await GET(
          new Request('http://app.localhost/api/docs-media/workspace/shot.webp'),
          context(['workspace', 'shot.webp']),
        )
      ).status,
    ).toBe(404);

    process.env.DOCS_INTERNAL_URL = 'not a url';
    expect(
      (
        await GET(
          new Request('http://app.localhost/api/docs-media/workspace/shot.webp'),
          context(['workspace', 'shot.webp']),
        )
      ).status,
    ).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the routeSession response when unauthenticated', async () => {
    mocks.routeSession.mockResolvedValue(new Response(null, { status: 401 }));
    const response = await GET(
      new Request('http://app.localhost/api/docs-media/workspace/shot.webp'),
      context(['workspace', 'shot.webp']),
    );
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 404/416 upstream answers cleanly', async () => {
    fetchMock.mockResolvedValueOnce(new Response('missing', { status: 404 }));
    expect(
      (
        await GET(
          new Request('http://app.localhost/api/docs-media/workspace/missing.webp'),
          context(['workspace', 'missing.webp']),
        )
      ).status,
    ).toBe(404);

    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 416,
        headers: { 'content-range': 'bytes */12' },
      }),
    );
    const rangeResponse = await GET(
      new Request('http://app.localhost/api/docs-media/workspace/demo.webm', {
        headers: { range: 'bytes=99-100' },
      }),
      context(['workspace', 'demo.webm']),
    );
    expect(rangeResponse.status).toBe(416);
    expect(rangeResponse.headers.get('content-range')).toBe('bytes */12');
  });

  it('returns 502 for disallowed content types, upstream failures and network errors', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    );
    expect(
      (
        await GET(
          new Request('http://app.localhost/api/docs-media/workspace/evil.html'),
          context(['workspace', 'evil.html']),
        )
      ).status,
    ).toBe(502);

    fetchMock.mockResolvedValueOnce(new Response('boom', { status: 500 }));
    expect(
      (
        await GET(
          new Request('http://app.localhost/api/docs-media/workspace/shot.webp'),
          context(['workspace', 'shot.webp']),
        )
      ).status,
    ).toBe(502);

    fetchMock.mockRejectedValueOnce(new Error('docs down'));
    expect(
      (
        await GET(
          new Request('http://app.localhost/api/docs-media/workspace/shot.webp'),
          context(['workspace', 'shot.webp']),
        )
      ).status,
    ).toBe(502);
  });
});
