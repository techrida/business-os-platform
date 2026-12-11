import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
const api = vi.hoisted(() => ({ getPortalStatementPdf: vi.fn() }));
vi.mock('@/lib/session', () => auth);
vi.mock('@/lib/api.billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api.billing')>()),
  ...api,
}));

const { GET } = await import('./route');

const url = (query: string) => `https://portal.localhost/statement/download?${query}`;
const good = 'from=2026-10-01&to=2026-12-31';
const session = { accessToken: 'test-token' };

beforeEach(() => {
  vi.clearAllMocks();
  auth.getSession.mockResolvedValue(session);
  api.getPortalStatementPdf.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
});

it("downloads the caller's PDF and hides a switched-off statement as not found", async () => {
  const response = await GET(new Request(url(good)));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/pdf');
  expect(response.headers.get('content-disposition')).toBe(
    'attachment; filename="statement-2026-10-01-2026-12-31.pdf"',
  );
  // No customer id anywhere in the request, and the call receives only the period.
  expect(new URL(url(good)).searchParams.has('customer')).toBe(false);
  expect(api.getPortalStatementPdf).toHaveBeenCalledWith(session, {
    from: '2026-10-01',
    to: '2026-12-31',
  });

  api.getPortalStatementPdf.mockRejectedValue(new ApiError(404, 'Not found'));
  const gone = await GET(new Request(url(good)));
  expect(gone.status).toBe(404);
  expect(await gone.text()).toBe('Statement not found.');

  api.getPortalStatementPdf.mockClear();
  const badPeriod = await GET(new Request(url('from=2026-12-31&to=2026-10-01')));
  expect(badPeriod.status).toBe(400);
  expect(api.getPortalStatementPdf).not.toHaveBeenCalled();
});
