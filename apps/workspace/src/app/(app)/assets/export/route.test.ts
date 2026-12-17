import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  routeSession: vi.fn(),
  getGrants: vi.fn(),
  hasGrant: vi.fn(),
  exportAssets: vi.fn(),
}));

vi.mock('@/lib/bff', async (original) => {
  const actual = await original<typeof import('@/lib/bff')>();
  return {
    ...actual,
    routeSession: mocks.routeSession,
  };
});
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: mocks.hasGrant,
}));
vi.mock('@/lib/api-assets', () => ({
  exportAssets: mocks.exportAssets,
}));
vi.mock('../../settings/format', () => ({
  todayInKathmandu: () => '2026-12-17',
}));

import { GET } from './route';

const session = { accessToken: 'tok', orgKind: 'staff', roles: ['finance'] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue(session);
  mocks.getGrants.mockResolvedValue(new Map([['asset.read', 'org']]));
  mocks.hasGrant.mockImplementation((grants: Map<string, string>, perm: string) =>
    grants.has(perm),
  );
  mocks.exportAssets.mockResolvedValue([]);
});

describe('GET /assets/export', () => {
  it('returns 403 when asset.read grant is missing', async () => {
    mocks.getGrants.mockResolvedValue(new Map());

    const res = await GET(new Request('http://localhost/assets/export'));

    expect(res.status).toBe(403);
    expect(mocks.exportAssets).not.toHaveBeenCalled();
  });

  it('forwards filters and returns a formula-neutralized CSV when asset.read is granted', async () => {
    mocks.exportAssets.mockResolvedValue([
      {
        number: 'FA-2083-001',
        name: '=SUM(1,2)',
        assetClassName: 'Computers',
        status: 'active',
        acquiredOn: '2026-04-14',
        inServiceOn: '2026-04-15',
        cost: '100000.00',
        openingAccumulated: '0.00',
        netBookValueNpr: '100000.00',
        serialNo: 'SN-1',
        holderLabel: 'Main office',
        location: 'Kathmandu',
      },
    ]);

    const res = await GET(
      new Request('http://localhost/assets/export?status=active&holderKind=location&q=Laptop'),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="fixed-assets-2026-12-17.csv"',
    );
    expect(mocks.exportAssets).toHaveBeenCalledWith(session, {
      status: 'active',
      assetClassId: undefined,
      holderKind: 'location',
      q: 'Laptop',
    });
    const text = await res.text();
    expect(text).toContain('"Number","Name","Class"');
    expect(text).toContain("'=SUM(1,2)");
  });
});
