import { beforeEach, describe, expect, it, vi } from 'vitest';

import { listReorderRules, raiseReorderPurchaseRequest } from './api-reorder';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

import { apiFetch } from './api';

const session = { accessToken: 't' } as Session;
const id = '11111111-1111-4111-8111-111111111111';
const key = '22222222-2222-4222-8222-222222222222';

beforeEach(() => vi.mocked(apiFetch).mockReset());

describe('reorder API client', () => {
  it('builds the rule query and reads the total', async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      new Response('[]', { headers: { 'x-total-count': '3' } }),
    );
    expect(await listReorderRules(session, { itemId: id, limit: 100, offset: 0 })).toEqual({
      items: [],
      total: 3,
    });
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      `/v1/inventory/reorder-rules?itemId=${id}&limit=100&offset=0`,
    );
  });

  it('posts to the escaped alert path with the idempotency key', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ purchaseRequestId: id })));
    const body = {
      requestType: 'goods' as const,
      departmentId: id,
      costCenterId: id,
      budgetCode: 'IT-26',
      requiredBy: '2026-12-31',
      currency: 'NPR' as const,
      estimatedUnitPrice: '100.00',
    };
    expect(await raiseReorderPurchaseRequest(session, 'a/b', body, key)).toEqual({
      purchaseRequestId: id,
    });
    const [, path, init] = vi.mocked(apiFetch).mock.calls[0]!;
    expect(path).toBe('/v1/inventory/reorder-alerts/a%2Fb/purchase-request');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('idempotency-key')).toBe(key);
    expect(JSON.parse(init?.body as string)).toEqual(body);
  });
});
