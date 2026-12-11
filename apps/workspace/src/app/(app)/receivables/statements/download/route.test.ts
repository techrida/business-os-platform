import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  routeSession: vi.fn(),
  getCustomerStatementPdf: vi.fn(),
  getGrants: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ routeSession: mocks.routeSession }));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
vi.mock('@/lib/api-receivables', () => ({
  getCustomerStatementPdf: mocks.getCustomerStatementPdf,
}));
import { GET } from './route';
const customer = '11111111-1111-4111-8111-111111111111';
const url = `https://app.localhost/receivables/statements/download?customer=${customer}&from=2026-10-01&to=2026-12-31`;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue({ roles: ['accountant'] });
  mocks.getGrants.mockResolvedValue(new Map([['ar.read', 'all']]));
  mocks.getCustomerStatementPdf.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
});
it('answers the PDF as an attachment', async () => {
  const res = await GET(new Request(url));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/pdf');
  expect(res.headers.get('content-disposition')).toBe(
    'attachment; filename="statement-2026-10-01-2026-12-31.pdf"',
  );
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(await res.text()).toBe('%PDF');
  expect(mocks.getCustomerStatementPdf).toHaveBeenCalledWith(expect.anything(), customer, {
    from: '2026-10-01',
    to: '2026-12-31',
  });
});
it('refuses a missing customer, a bad period and a caller without ar.read in plain text', async () => {
  for (const target of [
    url.replace(`customer=${customer}`, 'customer='),
    url.replace('to=2026-12-31', 'to=2026-01-01'),
  ]) {
    const res = await GET(new Request(target));
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
  }
  mocks.getGrants.mockResolvedValue(new Map());
  const denied = await GET(new Request(url));
  expect(denied.status).toBe(403);
  expect(await denied.text()).toBe('Your roles do not include receivables.');
  expect(mocks.getCustomerStatementPdf).not.toHaveBeenCalled();
});
it('passes the renderer outage on as a readable message', async () => {
  for (const [status, message] of [
    [503, 'The statement cannot be made right now. Try again later.'],
    [404, 'Customer not found.'],
  ] as const) {
    mocks.getCustomerStatementPdf.mockRejectedValue(
      new ApiError(status, 'x', { code: 'statement_pdf_unavailable' }),
    );
    const res = await GET(new Request(url));
    expect(res.status).toBe(status);
    expect(await res.text()).toBe(message);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
  }
});
