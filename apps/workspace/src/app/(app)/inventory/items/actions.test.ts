import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(`redirect ${target}`);
  },
}));
const session = { accessToken: 't', orgKind: 'staff', roles: ['finance'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const perms = vi.hoisted(() => ({ held: new Set<string>() }));
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve((p: string) => perms.held.has(p)),
}));
const api = vi.hoisted(() => ({
  createCatalogItem: vi.fn(),
  updateCatalogItem: vi.fn(),
  setCatalogItemStatus: vi.fn(),
  addCatalogItemPrice: vi.fn(),
}));
vi.mock('@/lib/api-catalogue', () => api);

const { addPriceAction, createItemAction, setItemStatusAction, updateItemAction } =
  await import('./actions');
const { DUPLICATE_ITEM_CODE, DUPLICATE_PRICE_DATE } = await import('./copy');
const { IDLE } = await import('../../settings/action-state');

const ID = '11111111-1111-4111-8111-111111111111';
const UNIT = '33333333-3333-4333-8333-333333333333';
const KEY = '22222222-2222-4222-8222-222222222222';

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const refusal = (status: number, code: string, message: string) =>
  new ApiError(status, `failed with ${status}`, {
    error: { code, message, correlationId: 'c1' },
  });

const serviceForm = {
  idempotencyKey: KEY,
  code: 'SRV-01',
  name: 'Installation',
  description: '',
  itemType: 'service',
  tracking: 'serial',
  unitId: UNIT,
  categoryId: '',
  defaultTaxCodeId: '',
  brand: '',
  model: '',
  warrantyMonths: '',
  isSold: 'on',
};

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  perms.held = new Set(['catalogue.write', 'catalogue.price.write']);
});

describe('item actions', () => {
  it('sends tracking none for a non-stock item, maps a used code and refuses without the grant', async () => {
    api.createCatalogItem.mockResolvedValue({ id: ID, code: 'SRV-01' });
    await expect(createItemAction(IDLE, form(serviceForm))).rejects.toThrow(
      `redirect /inventory/items/${ID}`,
    );
    expect(bff.requireStaffSession).toHaveBeenCalledWith('/inventory/items');
    expect(api.createCatalogItem).toHaveBeenCalledWith(
      session,
      {
        code: 'SRV-01',
        name: 'Installation',
        itemType: 'service',
        tracking: 'none',
        unitId: UNIT,
        isSold: true,
        isPurchased: false,
      },
      KEY,
    );
    expect(cache.revalidatePath).toHaveBeenCalledWith('/inventory/items');

    api.createCatalogItem.mockRejectedValue(
      refusal(409, 'conflict', 'An item with this code already exists'),
    );
    const duplicate = await createItemAction(IDLE, form(serviceForm));
    expect(duplicate.status).toBe('error');
    expect(duplicate.fieldErrors?.code).toBe(DUPLICATE_ITEM_CODE);
    expect(duplicate.fields?.code).toBe('SRV-01');

    api.createCatalogItem.mockClear();
    perms.held = new Set();
    expect(await createItemAction(IDLE, form(serviceForm))).toEqual({
      status: 'error',
      message: 'Your roles do not include changing items.',
    });
    expect(api.createCatalogItem).not.toHaveBeenCalled();
  });

  it('keeps tracking for a stock item and words a missing name without calling the API', async () => {
    const state = await createItemAction(
      IDLE,
      form({ ...serviceForm, itemType: 'stock', name: '', unitId: '' }),
    );
    expect(api.createCatalogItem).not.toHaveBeenCalled();
    expect(state.fieldErrors).toEqual({ name: 'Enter a name.', unitId: 'Choose a unit.' });
    expect(state.fields?.tracking).toBe('serial');
  });

  it('clears emptied fields on edit and flags a stale version', async () => {
    api.updateCatalogItem.mockRejectedValue(refusal(409, 'conflict', 'Someone saved it first'));
    const state = await updateItemAction(
      IDLE,
      form({ ...serviceForm, id: ID, expectedVersion: '3', hsCode: '' }),
    );
    expect(api.updateCatalogItem).toHaveBeenCalledWith(
      session,
      ID,
      expect.objectContaining({
        description: null,
        hsCode: null,
        categoryId: null,
        brand: null,
        warrantyMonths: null,
        tracking: 'none',
        expectedVersion: 3,
      }),
      KEY,
    );
    expect(state.stale).toBe(true);
  });

  it('retires with the version and says which item', async () => {
    api.setCatalogItemStatus.mockResolvedValue({ id: ID, code: 'LAP-01' });
    expect(await setItemStatusAction(ID, 'retire', 4, KEY)).toEqual({
      status: 'ok',
      message: 'Retired LAP-01.',
    });
    expect(api.setCatalogItemStatus).toHaveBeenCalledWith(session, ID, 'retire', 4, KEY);
  });

  it('refuses an action other than retire or restore without calling the API', async () => {
    const fromBrowser: string = '../../admin';
    const state = await setItemStatusAction(ID, fromBrowser as 'retire', 4, KEY);
    expect(state.status).toBe('error');
    expect(api.setCatalogItemStatus).not.toHaveBeenCalled();
  });
});

describe('price action', () => {
  const priceForm = {
    idempotencyKey: KEY,
    itemId: ID,
    currency: 'NPR',
    unitPrice: '1250.00',
    effectiveFrom: '2026-12-06',
  };

  it('adds a price, maps a used date to the date field and refuses without the price grant', async () => {
    api.addCatalogItemPrice.mockResolvedValue({ id: ID });
    expect(await addPriceAction(IDLE, form(priceForm))).toEqual({
      status: 'ok',
      message: 'Added the NPR price from 2026-12-06.',
    });
    expect(api.addCatalogItemPrice).toHaveBeenCalledWith(
      session,
      ID,
      { currency: 'NPR', unitPrice: '1250.00', effectiveFrom: '2026-12-06' },
      KEY,
    );

    api.addCatalogItemPrice.mockRejectedValue(
      refusal(409, 'conflict', 'A price in this currency already starts on that date'),
    );
    const duplicate = await addPriceAction(IDLE, form(priceForm));
    expect(duplicate.fieldErrors?.effectiveFrom).toBe(DUPLICATE_PRICE_DATE);

    api.addCatalogItemPrice.mockClear();
    perms.held = new Set(['catalogue.write']);
    expect(await addPriceAction(IDLE, form(priceForm))).toEqual({
      status: 'error',
      message: 'Your roles do not include setting item prices.',
    });
    expect(api.addCatalogItemPrice).not.toHaveBeenCalled();
  });

  it('refuses a blank name on an edit instead of keeping the old one', async () => {
    const { code: _code, ...editForm } = serviceForm;
    const state = await updateItemAction(
      IDLE,
      form({ ...editForm, id: ID, expectedVersion: '2', name: '  ' }),
    );
    expect(state.fieldErrors?.name).toBe('Enter a name.');
    expect(api.updateCatalogItem).not.toHaveBeenCalled();
  });
});
