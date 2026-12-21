import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ listLegacySerials: vi.fn() }));
const bff = vi.hoisted(() => ({ routeSession: vi.fn() }));
const grants = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/lib/api-stock-adjustments', () => api);
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map()),
  hasGrant: () => grants.allowed,
}));
vi.mock('@/lib/bff', () => ({
  ...bff,
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  errorResponse: () => Response.json({ error: { message: 'failed' } }, { status: 502 }),
}));

const { GET } = await import('./route');
const get = (q?: string) =>
  GET(
    new Request(
      `https://workspace.test/inventory/adjustments/legacy-serials${q === undefined ? '' : `?q=${q}`}`,
    ),
  );

beforeEach(() => {
  api.listLegacySerials.mockReset();
  bff.routeSession.mockResolvedValue({ roles: ['accountant'] });
  grants.allowed = true;
});

it('lists legacy receipt serials with the grant', async () => {
  const items = [
    {
      serialNo: 'L-1',
      receiptNumber: 'GRN-1',
      receivedAt: '2026-12-01',
      description: 'Legacy line',
      duplicate: true,
      inRegister: false,
    },
  ];
  api.listLegacySerials.mockResolvedValue({ items, total: 1 });
  const res = await get('l-1');
  expect(api.listLegacySerials).toHaveBeenCalledWith(expect.anything(), {
    q: 'l-1',
    limit: 100,
    offset: 0,
  });
  expect(await res.json()).toEqual({ serials: items });
});

it('asks without a query and refuses a caller without the grant', async () => {
  api.listLegacySerials.mockResolvedValue({ items: [], total: 0 });
  await get('');
  expect(api.listLegacySerials).toHaveBeenCalledWith(expect.anything(), {
    q: undefined,
    limit: 100,
    offset: 0,
  });
  grants.allowed = false;
  const res = await get('x');
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({
    error: { message: 'Your roles do not include stock adjustments.' },
  });
});
