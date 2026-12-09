import { describe, expect, it } from 'vitest';

import {
  AddCatalogItemPriceBodySchema,
  CreateCatalogItemBodySchema,
  UpdateCatalogItemBodySchema,
} from './catalogue.js';

const validItem = {
  code: 'LAP-01',
  name: 'Laptop',
  itemType: 'non_stock',
  tracking: 'none',
  unitId: '7f1c3f2e-2a4b-4c6d-8e9f-0a1b2c3d4e5f',
  isSold: true,
  isPurchased: true,
} as const;

describe('catalogue contracts', () => {
  it('refuses unknown keys, bad HS codes and negative prices; update accepts null to clear', () => {
    expect(CreateCatalogItemBodySchema.safeParse(validItem).success).toBe(true);
    expect(CreateCatalogItemBodySchema.safeParse({ ...validItem, extra: 1 }).success).toBe(false);
    expect(CreateCatalogItemBodySchema.safeParse({ ...validItem, hsCode: '12' }).success).toBe(
      false,
    );
    expect(
      CreateCatalogItemBodySchema.safeParse({ ...validItem, standardCost: '-1.00' }).success,
    ).toBe(false);

    expect(
      UpdateCatalogItemBodySchema.safeParse({ hsCode: null, expectedVersion: 1 }).success,
    ).toBe(true);
    expect(UpdateCatalogItemBodySchema.safeParse({ extra: 1, expectedVersion: 1 }).success).toBe(
      false,
    );

    const price = { currency: 'NPR', unitPrice: '100.00', effectiveFrom: '2026-01-01' };
    expect(AddCatalogItemPriceBodySchema.safeParse(price).success).toBe(true);
    expect(AddCatalogItemPriceBodySchema.safeParse({ ...price, currency: 'EUR' }).success).toBe(
      false,
    );
  });
});
