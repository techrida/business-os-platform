import { beforeEach, describe, expect, it, vi } from 'vitest';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  routeSession: vi.fn(),
  apiFetch: vi.fn(),
}));

vi.mock('@/lib/bff', () => ({
  routeSession: mocks.routeSession,
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock('@/lib/api', () => ({ apiFetch: mocks.apiFetch }));

import { GET } from './route';

const session = { accessToken: 'integration-test-token' };

const call = (key: string, query = '') =>
  GET(new Request(`http://localhost/reports/export/${key}${query}`), {
    params: Promise.resolve({ key }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue(session);
});

describe('report CSV download', () => {
  it('passes the CSV through and words a refusal', async () => {
    mocks.apiFetch.mockResolvedValue(
      new Response('a,b\r\n', {
        status: 200,
        headers: { 'content-disposition': 'attachment; filename="pipeline-2026-12-11.csv"' },
      }),
    );
    const passed = await call('pipeline', '?from=2026-11-01');
    expect(await passed.text()).toBe('a,b\r\n');
    expect(passed.headers.get('content-disposition')).toBe(
      'attachment; filename="pipeline-2026-12-11.csv"',
    );
    expect(passed.headers.get('cache-control')).toBe('no-store');

    mocks.apiFetch.mockResolvedValue(
      Response.json({ error: { code: 'forbidden' } }, { status: 403 }),
    );
    const refused = await call('pipeline');
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toBe(
      'Your roles do not include exporting this report.',
    );

    mocks.apiFetch.mockClear();
    const bad = await call('Bad-Key');
    expect(bad.status).toBe(404);
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });
});
