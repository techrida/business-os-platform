import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
const api = vi.hoisted(() => ({ getCustomerStatementPdf: vi.fn() }));
vi.mock('@/lib/session', () => auth);
// GET /v1/me for an unedited role answers the role's default grants; a test sets `live` for an edited one.
const grants = vi.hoisted(() => ({ live: undefined as Map<string, string> | undefined }));
vi.mock('@/lib/grants', async () => {
  const { DEFAULT_ROLE_PERMISSIONS } = await import('@bos/contracts');
  return {
    getGrants: (s: { roles: string[] }) =>
      Promise.resolve(
        grants.live ??
          new Map(
            s.roles.flatMap((r) =>
              Object.entries(DEFAULT_ROLE_PERMISSIONS[r as keyof typeof DEFAULT_ROLE_PERMISSIONS]),
            ),
          ),
      ),
    hasGrant: (g: Map<string, string>, p: string) => g.has(p),
  };
});
vi.mock('@/lib/api-receivables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-receivables')>()),
  ...api,
}));

const { GET } = await import('./route');

const CUSTOMER = '11111111-1111-4111-8111-111111111111';
const url = (query: string) =>
  `https://app.localhost/receivables/statements/download?${query}`;
const good = `customer=${CUSTOMER}&from=2026-10-01&to=2026-12-31`;

beforeEach(() => {
  vi.clearAllMocks();
  grants.live = undefined;
  auth.getSession.mockResolvedValue({
    id: 'session',
    sub: 'user',
    orgId: 'entity',
    orgKind: 'staff',
    roles: ['accountant'],
    accessToken: 'test-token',
    accessExp: 1,
    createdAt: 1,
    lastSeenAt: 1,
  });
  api.getCustomerStatementPdf.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
});

it('answers the PDF as an attachment', async () => {
  const response = await GET(new Request(url(good)));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/pdf');
  expect(response.headers.get('content-disposition')).toBe(
    'attachment; filename="statement-2026-10-01-2026-12-31.pdf"',
  );
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(api.getCustomerStatementPdf).toHaveBeenCalledWith(
    expect.anything(),
    CUSTOMER,
    { from: '2026-10-01', to: '2026-12-31' },
  );
});

it('refuses a missing customer, a bad period and a caller without ar.read in plain text', async () => {
  const missing = await GET(new Request(url('from=2026-10-01&to=2026-12-31')));
  expect(missing.status).toBe(400);
  expect(missing.headers.get('content-type')).toContain('text/plain');

  const badPeriod = await GET(
    new Request(url(`customer=${CUSTOMER}&from=2026-12-31&to=2026-10-01`)),
  );
  expect(badPeriod.status).toBe(400);
  expect(badPeriod.headers.get('content-type')).toContain('text/plain');

  auth.getSession.mockResolvedValue({
    id: 'session',
    sub: 'user',
    orgId: 'entity',
    orgKind: 'staff',
    roles: ['sales'],
    accessToken: 'test-token',
    accessExp: 1,
    createdAt: 1,
    lastSeenAt: 1,
  });
  const refused = await GET(new Request(url(good)));
  expect(refused.status).toBe(403);
  expect(await refused.text()).toBe('Your roles do not include receivables.');
  expect(refused.headers.get('content-type')).toContain('text/plain');
  expect(api.getCustomerStatementPdf).not.toHaveBeenCalled();
});

it('passes the renderer outage on as a readable message', async () => {
  api.getCustomerStatementPdf.mockRejectedValue(
    new ApiError(503, 'x', { code: 'statement_pdf_unavailable' }),
  );
  const outage = await GET(new Request(url(good)));
  expect(outage.status).toBe(503);
  expect(await outage.text()).toBe('The statement cannot be made right now. Try again later.');

  api.getCustomerStatementPdf.mockRejectedValue(new ApiError(404, 'gone'));
  const gone = await GET(new Request(url(good)));
  expect(gone.status).toBe(404);
  expect(await gone.text()).toBe('Customer not found.');
});
