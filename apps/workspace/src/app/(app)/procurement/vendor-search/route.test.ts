import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ listVendors: vi.fn() }));
const bff = vi.hoisted(() => ({ routeSession: vi.fn() }));
const grant = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/lib/api-vendors', () => api);
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map()),
  hasGrant: () => grant.allowed,
}));
vi.mock('@/lib/bff', () => ({
  ...bff,
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
  errorResponse: () => Response.json({ error: { message: 'failed' } }, { status: 502 }),
}));

const { GET } = await import('./route');
const get = (q?: string) => {
  const query = q === undefined ? '' : `?${new URLSearchParams({ q })}`;
  return GET(new Request(`https://workspace.test/procurement/vendor-search${query}`));
};

beforeEach(() => {
  api.listVendors.mockReset();
  bff.routeSession.mockResolvedValue({ roles: ['procurement'] });
  grant.allowed = true;
});

describe('approved vendor search', () => {
  it('requires vendor.read', async () => {
    grant.allowed = false;
    const response = await get('himal');
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { message: 'Your roles do not allow reading vendors.' },
    });
    expect(api.listVendors).not.toHaveBeenCalled();
  });

  it('does not query for an empty search', async () => {
    expect(await (await get('  ')).json()).toEqual({ vendors: [] });
    expect(api.listVendors).not.toHaveBeenCalled();
  });

  it('trims and caps the query, and returns the approved matches as options', async () => {
    api.listVendors.mockResolvedValue({
      items: [{ id: 'v1', legalName: 'Himal Traders', pan: '123456789' }],
      total: 1,
    });
    const query = `  ${'H'.repeat(250)}  `;
    const response = await get(query);
    expect(api.listVendors).toHaveBeenCalledWith(expect.anything(), {
      limit: 20,
      offset: 0,
      q: 'H'.repeat(200),
      status: 'approved',
    });
    expect(await response.json()).toEqual({
      vendors: [{ id: 'v1', label: 'Himal Traders', description: 'PAN 123456789' }],
    });
  });
});
