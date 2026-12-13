import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ read: vi.fn(), grants: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-payables-aging', () => ({ getPayablesAging: mocks.read }));
vi.mock('@/lib/bff', () => ({
  routeSession: () => Promise.resolve({}),
  jsonResponse: (body: unknown, status: number) => Response.json(body, { status }),
  errorResponse: () => new Response(null, { status: 500 }),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.grants,
  hasGrant: (grants: Set<string>, permission: string) => grants.has(permission),
}));
import { GET } from './route';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.grants.mockResolvedValue(new Set());
  mocks.read.mockResolvedValue({
    asOf: '2026-12-05',
    rows: [],
    totalsNpr: {
      current: '0.00',
      d1_15: '0.00',
      d16_30: '0.00',
      d31_60: '0.00',
      d61_90: '0.00',
      d91_plus: '0.00',
    },
  });
});
it('W8 the aging export needs ap.read and asks the API with export=1', async () => {
  const request = new Request('https://workspace.test/payables/aging/export?asOf=2026-12-05');
  expect((await GET(request)).status).toBe(403);
  expect(mocks.read).not.toHaveBeenCalled();
  mocks.grants.mockResolvedValue(new Set(['ap.read']));
  const res = await GET(request);
  expect(res.headers.get('content-type')).toContain('text/csv');
  const csv = await res.text();
  expect(csv).toContain('"Vendor","Currency","Current","1-15 days","16-30 days"');
  expect(mocks.read).toHaveBeenCalledWith({}, { asOf: '2026-12-05', export: '1' });
});
