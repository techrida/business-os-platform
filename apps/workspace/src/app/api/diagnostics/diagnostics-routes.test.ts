import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  grants: new Set<string>(['diagnostics.read', 'diagnostics.export']),
  idToken: 'step-up-proof-token',
  session: {
    accessToken: 'access',
    orgKind: 'staff',
    roles: ['founder'],
  } as Session,
  fetch: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', async (original) => {
  const actual = await original<typeof import('@/lib/bff')>();
  return {
    ...actual,
    routeSession: async () => m.session,
    isSameOrigin: (req: Request) => req.headers.get('origin') === 'https://app.test',
  };
});
vi.mock('@/lib/grants', () => ({
  getGrants: async () => new Map([...m.grants].map((permission) => [permission, 'all'])),
  hasGrant: (grants: Map<string, unknown>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/api-me', () => ({ readIdToken: async () => m.idToken }));
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>();
  return { ...actual, apiFetch: (...args: unknown[]) => m.fetch(...args) };
});

const { POST: search } = await import('./search/route');
const { POST: detail } = await import('./detail/route');
const { POST: exportRoute } = await import('./export/route');

const searchBody = {
  fromMs: 1_000,
  toMs: 2_000,
  actorId: '33333333-3333-4333-8333-333333333333',
};

const post = (url: string, body: unknown, origin = 'https://app.test') =>
  new Request(url, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => {
  vi.clearAllMocks();
  m.grants = new Set(['diagnostics.read', 'diagnostics.export']);
  m.idToken = 'step-up-proof-token';
  m.session = { accessToken: 'access', orgKind: 'staff', roles: ['founder'] } as Session;
});

describe('diagnostics BFF routes', () => {
  it('forwards safe and private filters in the body with the step-up proof and returns alerts', async () => {
    m.fetch.mockResolvedValue(
      json(200, {
        items: [],
        nextCursor: null,
        truncated: false,
        alerts: [
          {
            rule: 'failure_burst',
            severity: 'warn',
            surface: 'workspace',
            release: 'v1',
            summary: '3 failures',
          },
        ],
      }),
    );
    const res = await search(post('https://app.test/api/diagnostics/search', searchBody));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { alerts: unknown[] };
    expect(body.alerts).toHaveLength(1);
    expect(m.fetch).toHaveBeenCalledOnce();
    const [, path, init] = m.fetch.mock.calls[0] as [Session, string, RequestInit];
    expect(path).toBe('/v1/diagnostics/search');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-bos-id-token']).toBe('step-up-proof-token');
    expect(JSON.parse(init.body as string)).toEqual({ ...searchBody, limit: 50 });
    expect(JSON.stringify(body)).not.toContain('step-up-proof-token');
  });

  it('refuses another origin and missing live grants before calling the API', async () => {
    const badOrigin = await search(
      post('https://app.test/api/diagnostics/search', searchBody, 'https://evil.test'),
    );
    expect(badOrigin.status).toBe(403);
    m.grants = new Set(['diagnostics.read']);
    const forbidden = await exportRoute(
      post('https://app.test/api/diagnostics/export', searchBody),
    );
    expect(forbidden.status).toBe(403);
    expect(m.fetch).not.toHaveBeenCalled();
  });

  it('maps a stale step-up to its own code and never echoes the proof', async () => {
    m.fetch.mockResolvedValue(
      json(401, {
        error: { code: 'step_up_required', message: 'Sign in again', correlationId: 'c-1' },
      }),
    );
    const res = await search(post('https://app.test/api/diagnostics/search', searchBody));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: 'step_up_required' } });
  });

  it('streams an export as an NDJSON attachment', async () => {
    m.fetch.mockResolvedValue(
      new Response('{"id":"x"}\n', {
        headers: {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'content-disposition': 'attachment; filename="diagnostics-export.jsonl"',
        },
      }),
    );
    const res = await exportRoute(post('https://app.test/api/diagnostics/export', searchBody));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="diagnostics-export.jsonl"',
    );
    expect(await res.text()).toBe('{"id":"x"}\n');
  });

  it('maps a missing event to 404', async () => {
    m.fetch.mockResolvedValue(
      json(404, { error: { code: 'not_found', message: 'Event not found' } }),
    );
    const res = await detail(
      post('https://app.test/api/diagnostics/detail', {
        eventId: '44444444-4444-4444-8444-444444444444',
        receivedDay: '2027-01-02',
      }),
    );
    expect(res.status).toBe(404);
  });
});
