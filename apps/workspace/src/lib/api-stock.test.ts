import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from './api';
import { getItemAvailability, listStock, listStockMovements } from './api-stock';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const session = { roles: ['warehouse'] } as Session;

beforeEach(() => vi.clearAllMocks());

describe('stock client', () => {
  it('builds the stock and movement queries', async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      new Response('[]', { headers: { 'x-total-count': '30' } }),
    );
    const stock = await listStock(session, {
      q: 'cab',
      warehouseId: ['a', 'b'],
      onlyAvailable: true,
      limit: 25,
      offset: 0,
    });
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/inventory/stock?q=cab&warehouseId=a&warehouseId=b&onlyAvailable=true&limit=25&offset=0',
    );
    expect(stock).toEqual({ items: [], total: 30 });

    vi.mocked(apiFetch).mockResolvedValue(new Response('[]'));
    await listStockMovements(session, { itemId: 'i', from: '2026-01-01', limit: 10, offset: 0 });
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/inventory/movements?itemId=i&from=2026-01-01&limit=10&offset=0',
    );

    const zero = { onHand: '0.0000', reserved: '0.0000', available: '0.0000', onOrder: '0.0000' };
    vi.mocked(apiFetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          itemId: '11111111-1111-4111-8111-111111111111',
          warehouses: [],
          totals: zero,
        }),
      ),
    );
    await getItemAvailability(session, 'x/y');
    expect(apiFetch).toHaveBeenLastCalledWith(
      session,
      '/v1/catalogue/items/x%2Fy/availability',
      undefined,
    );
  });
});
