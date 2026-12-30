import { describe, expect, it } from 'vitest';

import { ClientCatalogResponseSchema, UpdateClientCatalogBodySchema } from './client-catalog.js';

const ITEM = {
  id: '0a000000-0000-4000-8000-000000000001',
  code: 'ITEM-1',
  name: 'Steel pipe',
  categoryName: 'Pipes',
  unitName: 'nos',
  unitPrice: '120.00',
};

describe('client catalog contracts', () => {
  it('accepts a split of available and visible items, with null price and category allowed', () => {
    expect(
      ClientCatalogResponseSchema.parse({
        mode: 'org_default',
        useCustomItems: false,
        available: [{ ...ITEM, categoryName: null, unitPrice: null }],
        visible: [ITEM],
      }),
    ).toMatchObject({ mode: 'org_default', visible: [ITEM] });
  });

  it('refuses a negative price', () => {
    expect(() =>
      ClientCatalogResponseSchema.parse({
        mode: 'custom',
        useCustomItems: true,
        available: [{ ...ITEM, unitPrice: '-1.00' }],
        visible: [],
      }),
    ).toThrow();
  });

  it('refuses an item with an unknown field (strict)', () => {
    expect(() =>
      ClientCatalogResponseSchema.parse({
        mode: 'org_default',
        useCustomItems: false,
        available: [{ ...ITEM, hsCode: '1234' }],
        visible: [],
      }),
    ).toThrow();
  });

  it('accepts the org default or a customer override, and refuses a non-uuid id', () => {
    expect(UpdateClientCatalogBodySchema.parse({ itemIds: [] })).toEqual({ itemIds: [] });
    expect(
      UpdateClientCatalogBodySchema.parse({
        customerId: ITEM.id,
        useCustomItems: true,
        itemIds: [ITEM.id],
      }),
    ).toMatchObject({ useCustomItems: true });
    expect(() => UpdateClientCatalogBodySchema.parse({ itemIds: ['nope'] })).toThrow();
  });
});
