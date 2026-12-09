import { describe, expect, it } from 'vitest';

import { CreateWarehouseBodySchema, UpdateWarehouseBodySchema } from './warehouses.js';

describe('warehouse contracts (S21)', () => {
  it('refuses a long code, an unknown key and a half address; isDefault on update is only true', () => {
    const body = {
      code: 'WH1',
      name: 'One',
      address: { line: 'Street 1', city: 'Kathmandu', country: 'NP' },
    };
    expect(CreateWarehouseBodySchema.safeParse(body).success).toBe(true);
    expect(CreateWarehouseBodySchema.safeParse({ ...body, code: 'A'.repeat(21) }).success).toBe(
      false,
    );
    expect(CreateWarehouseBodySchema.safeParse({ ...body, extra: 1 }).success).toBe(false);
    expect(
      CreateWarehouseBodySchema.safeParse({
        ...body,
        address: { line: 'Street 1', city: 'Kathmandu' },
      }).success,
    ).toBe(false);

    expect(
      UpdateWarehouseBodySchema.safeParse({ isDefault: false, expectedVersion: 1 }).success,
    ).toBe(false);
    expect(
      UpdateWarehouseBodySchema.safeParse({ isDefault: true, expectedVersion: 1 }).success,
    ).toBe(true);
    expect(UpdateWarehouseBodySchema.safeParse({ address: null, expectedVersion: 1 }).success).toBe(
      true,
    );
  });
});
