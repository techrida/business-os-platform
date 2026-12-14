import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Session } from './session';

const { apiFetch } = vi.hoisted(() => ({
  apiFetch: vi.fn<(session: Session, path: string, init?: RequestInit) => Promise<Response>>(),
}));

vi.mock('server-only', () => ({}));
vi.mock('./api', () => ({
  apiFetch,
  readBody: () => Promise.resolve(view),
}));

import { getStockValuation, startStockValuation } from './api-gl-stock-valuation';

const session: Session = {
  id: 'A'.repeat(43),
  sub: 'user-1',
  orgId: '11111111-1111-4111-8111-111111111111',
  orgKind: 'staff',
  roles: ['finance'],
  accessToken: 'token',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};

const view = {
  startDate: null,
  available: false,
  categoriesMissingLinks: [],
  version: 1,
};

afterEach(() => apiFetch.mockReset());

describe('stock valuation API client', () => {
  it('W1 calls the read and start routes with their contracts', async () => {
    apiFetch.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify(view), { status: 200 })),
    );
    await expect(getStockValuation(session)).resolves.toEqual(view);
    expect(apiFetch).toHaveBeenLastCalledWith(session, '/v1/gl/stock-valuation', undefined);

    const body = { expectedVersion: 1, startDate: '2026-11-01' };
    await expect(startStockValuation(session, body, 'key-1')).resolves.toEqual(view);
    const [, path, init] = apiFetch.mock.calls.at(-1)!;
    expect(path).toBe('/v1/gl/stock-valuation/start');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'key-1' },
      body: JSON.stringify(body),
    });
  });
});
