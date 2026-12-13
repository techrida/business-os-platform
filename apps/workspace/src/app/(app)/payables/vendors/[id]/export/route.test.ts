import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ read: vi.fn(), grants: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-payables-aging', () => ({ getVendorStatement: mocks.read }));
vi.mock('@/lib/bff', () => ({
  routeSession: () => Promise.resolve({}),
  jsonResponse: (body: unknown, status: number) => Response.json(body, { status }),
  errorResponse: () => new Response(null, { status: 500 }),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.grants,
  hasGrant: (g: Set<string>, p: string) => g.has(p),
}));
import { GET } from './route';
const id = '11111111-1111-4111-8111-111111111111';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.grants.mockResolvedValue(new Set(['ap.read']));
  mocks.read.mockResolvedValue([
    {
      currency: 'NPR',
      opening: '1000.00',
      closing: '600.00',
      lines: [
        {
          date: '2026-11-05',
          kind: 'payment',
          number: 'P1',
          debit: '400.00',
          credit: '0.00',
          balance: '600.00',
        },
      ],
    },
  ]);
});
it('exports the opening, payment and closing through the statement audit request', async () => {
  const res = await GET(
    new Request('https://workspace.test/statement?from=2026-11-01&to=2026-12-05'),
    { params: Promise.resolve({ id }) },
  );
  expect(res.status).toBe(200);
  const csv = await res.text();
  expect(csv).toContain('Opening balance');
  expect(csv).toContain('Payment');
  expect(csv).toContain('Closing balance');
  expect(mocks.read).toHaveBeenCalledWith({}, id, {
    from: '2026-11-01',
    to: '2026-12-05',
    export: '1',
  });
});
it('refuses missing grants, invalid ids and reversed or impossible periods before fetching', async () => {
  const ctx = { params: Promise.resolve({ id }) },
    req = new Request('https://workspace.test/statement?from=2026-12-05&to=2026-12-01');
  expect((await GET(req, ctx)).status).toBe(400);
  expect(
    (await GET(new Request('https://workspace.test/statement?from=2026-02-30&to=2026-12-05'), ctx))
      .status,
  ).toBe(400);
  expect((await GET(req, { params: Promise.resolve({ id: 'invalid' }) })).status).toBe(404);
  mocks.grants.mockResolvedValue(new Set());
  expect((await GET(req, ctx)).status).toBe(403);
  expect(mocks.read).not.toHaveBeenCalled();
});
