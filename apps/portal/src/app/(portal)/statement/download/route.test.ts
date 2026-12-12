import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ routeSession: vi.fn(), getPortalStatementPdf: vi.fn() }));
vi.mock('@/lib/bff', () => ({ routeSession: mocks.routeSession }));
vi.mock('@/lib/api.billing', () => ({ getPortalStatementPdf: mocks.getPortalStatementPdf }));
import { GET } from './route';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue({ accessToken: 'test' });
  mocks.getPortalStatementPdf.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
});
it("downloads the caller's PDF and hides a switched-off statement as not found", async () => {
  const url = 'https://portal.localhost/statement/download?from=2026-10-01&to=2026-12-31';
  const ok = await GET(new Request(url));
  expect(ok.status).toBe(200);
  expect(ok.headers.get('content-type')).toBe('application/pdf');
  expect(ok.headers.get('cache-control')).toBe('no-store');
  expect(mocks.getPortalStatementPdf).toHaveBeenCalledWith(expect.anything(), {
    from: '2026-10-01',
    to: '2026-12-31',
  });
  mocks.getPortalStatementPdf.mockRejectedValue(new ApiError(404, 'off'));
  const hidden = await GET(new Request(url));
  expect(hidden.status).toBe(404);
  expect(await hidden.text()).toBe('Statement not found.');
  mocks.getPortalStatementPdf.mockClear();
  const bad = await GET(new Request(url.replace('2026-12-31', '2026-01-01')));
  expect(bad.status).toBe(400);
  expect(mocks.getPortalStatementPdf).not.toHaveBeenCalled();
});
