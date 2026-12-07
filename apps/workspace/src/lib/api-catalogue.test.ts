import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from './api';
import { listCatalogItems, setCatalogItemStatus } from './api-catalogue';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const id = '11111111-1111-4111-8111-111111111111';
const unitId = '33333333-3333-4333-8333-333333333333';
const key = '22222222-2222-4222-8222-222222222222';
const session = { roles: ['finance'] } as Session;

const listItem = {
  id,
  code: 'LAP-01',
  name: 'Laptop',
  itemType: 'stock',
  tracking: 'serial',
  unitId,
  unitCode: 'pcs',
  categoryId: null,
  categoryName: null,
  status: 'active',
  salePrice: { currency: 'NPR', unitPrice: '1200.00' },
  availableQuantity: null,
};
const view = {
  ...listItem,
  status: 'retired',
  description: null,
  hsCode: null,
  defaultTaxCodeId: null,
  brand: null,
  model: null,
  warrantyMonths: null,
  isSold: true,
  isPurchased: true,
  version: 4,
  retiredAt: '2026-12-06T09:30:00.000Z',
  prices: [],
  can: { edit: false, price: false, retire: false, restore: true },
};

beforeEach(() => vi.clearAllMocks());

describe('catalogue client', () => {
  it('builds the item list query and reads the total', async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      new Response(JSON.stringify([listItem]), { headers: { 'x-total-count': '40' } }),
    );
    const result = await listCatalogItems(session, {
      q: 'lap',
      itemType: ['stock', 'service'],
      status: ['active'],
      limit: 25,
      offset: 25,
    });
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/catalogue/items?q=lap&itemType=stock&itemType=service&status=active&limit=25&offset=25',
    );
    expect(result).toEqual({ items: [listItem], total: 40 });
  });

  it('sends the sold and purchased filters as words', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response('[]'));
    await listCatalogItems(session, { isSold: true, isPurchased: false, limit: 20, offset: 0 });
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(
      session,
      '/v1/catalogue/items?isSold=true&isPurchased=false&limit=20&offset=0',
    );
  });

  it('posts the expected version to the retire route with the idempotency key', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(view)));
    expect(await setCatalogItemStatus(session, id, 'retire', 3, key)).toEqual(view);
    const [, path, init] = vi.mocked(apiFetch).mock.calls[0]!;
    expect(path).toBe(`/v1/catalogue/items/${id}/retire`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('idempotency-key')).toBe(key);
    expect(JSON.parse(init?.body as string)).toEqual({ expectedVersion: 3 });
  });

  it('keeps the status action inside one path segment', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(view)));
    const fromCaller: string = '../../admin';
    await setCatalogItemStatus(session, id, fromCaller as 'retire', 3, key);
    const [, path] = vi.mocked(apiFetch).mock.calls[0]!;
    expect(path).toBe(`/v1/catalogue/items/${id}/..%2F..%2Fadmin`);
  });
});
