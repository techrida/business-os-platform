import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from './route';
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ routeSession: vi.fn(), apiFetch: vi.fn() }));
vi.mock('@/lib/bff', () => ({
  routeSession: mocks.routeSession,
  jsonResponse: (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { 'cache-control': 'no-store' } }),
}));
vi.mock('@/lib/api', () => ({ apiFetch: mocks.apiFetch }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue({ accessToken: 't' });
});
const get = (key = 'pipeline') =>
  GET(new Request('https://workspace.test/reports/export/pipeline?owner=one&ignored=yes'), {
    params: Promise.resolve({ key }),
  });
it('passes the CSV through and words a refusal', async () => {
  const csv = '\ufeff"Value"\r\n"10"\r\n';
  mocks.apiFetch.mockResolvedValue(
    new Response(csv, {
      headers: { 'content-disposition': 'attachment; filename="pipeline-2026-12-11.csv"' },
    }),
  );
  const ok = await get();
  expect(new Uint8Array(await ok.arrayBuffer())).toEqual(new TextEncoder().encode(csv));
  expect(ok.headers.get('content-disposition')).toContain('pipeline-2026-12-11.csv');
  expect(ok.headers.get('cache-control')).toBe('no-store');
  expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
  expect(mocks.apiFetch).toHaveBeenCalledWith(
    expect.anything(),
    '/v1/reports/pipeline/export.csv?owner=one',
  );
  mocks.apiFetch.mockResolvedValue(new Response(null, { status: 403 }));
  const denied = await get();
  expect(denied.status).toBe(403);
  expect(await denied.json()).toEqual({
    error: { message: 'Your roles do not include exporting this report.' },
  });
  mocks.apiFetch.mockClear();
  expect((await get('Bad-Key')).status).toBe(404);
  expect(mocks.apiFetch).not.toHaveBeenCalled();
});
it('keeps session refusals and words upstream failures', async () => {
  mocks.routeSession.mockResolvedValue(new Response(null, { status: 401 }));
  expect((await get()).status).toBe(401);
  expect(mocks.apiFetch).not.toHaveBeenCalled();
  mocks.routeSession.mockResolvedValue({ accessToken: 't' });
  for (const status of [404, 500]) {
    mocks.apiFetch.mockResolvedValue(new Response(null, { status }));
    expect((await get()).status).toBe(status === 404 ? 404 : 502);
  }
  mocks.apiFetch.mockRejectedValue(new Error('offline'));
  expect((await get()).status).toBe(502);
});
