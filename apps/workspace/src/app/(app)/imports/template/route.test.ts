import { PARTY_IMPORT_COLUMNS } from '@bos/contracts';
import { beforeEach, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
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

const { GET } = await import('./route');
const sales: Session = {
  id: 'A'.repeat(43),
  sub: 'u1',
  orgId: 'o1',
  orgKind: 'staff',
  roles: ['sales'],
  accessToken: 't',
  accessExp: 2_000_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};
const req = (query = '') => new Request(`https://app.test/imports/template${query}`);

beforeEach(() => {
  grants.live = undefined;
  getSession.mockResolvedValue(sales);
});

it('allows a role with either write grant and refuses one with neither', async () => {
  expect((await GET(req())).status).toBe(200);
  grants.live = new Map();
  expect((await GET(req())).status).toBe(403);
  grants.live = new Map([
    ['customer.write', 'all'],
    ['vendor.write', 'all'],
  ]);
  expect((await GET(req())).status).toBe(200);
  getSession.mockResolvedValue(null);
  expect((await GET(req())).status).toBe(401);
});

it('downloads the one master CSV template with private headers', async () => {
  grants.live = new Map([
    ['customer.write', 'all'],
    ['vendor.write', 'all'],
  ]);
  const res = await GET(req());
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  expect(res.headers.get('content-disposition')).toBe(
    'attachment; filename="parties-import-template.csv"',
  );
  expect(res.headers.get('cache-control')).toBe('no-store');
  const header = (await res.text()).replace('﻿', '').split('\r\n')[0];
  expect(header).toBe(PARTY_IMPORT_COLUMNS.map((c) => `"${c}"`).join(','));
});

it('downloads the same master template as .xlsx and refuses unknown formats', async () => {
  grants.live = new Map([
    ['customer.write', 'all'],
    ['vendor.write', 'all'],
  ]);
  const res = await GET(req('?format=xlsx'));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  expect(res.headers.get('content-disposition')).toBe(
    'attachment; filename="parties-import-template.xlsx"',
  );
  expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(100);
  expect((await GET(req('?format=pdf'))).status).toBe(400);
});
