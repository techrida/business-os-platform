// Unit test of the warehouse view mappers. No database.
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/warehouses/warehouse.rules.test.ts
import { WarehouseViewSchema } from '@bos/contracts';
import type { warehouseLocations, warehouses } from '@bos/db';
import { describe, expect, it } from 'vitest';

import { warehouseView } from './warehouse.rules';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';

const at = new Date('2026-12-06T00:00:00Z');

function warehouseRow(
  address: unknown = null,
): typeof warehouses.$inferSelect {
  return {
    id: WAREHOUSE,
    tenantId: TENANT,
    organizationId: ORG,
    code: 'MAIN',
    name: 'Main',
    address,
    status: 'active',
    isDefault: true,
    retiredAt: null,
    version: 1,
    createdAt: at,
    updatedAt: at,
  };
}

let n = 0;
function location(
  code: string,
  kind: 'storage' | 'quarantine' | 'transit',
  warehouseId = WAREHOUSE,
): typeof warehouseLocations.$inferSelect {
  n += 1;
  return {
    id: `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`,
    tenantId: TENANT,
    organizationId: ORG,
    warehouseId,
    code,
    name: code,
    kind,
    status: 'active',
    version: 1,
    createdAt: at,
    updatedAt: at,
  };
}

describe('warehouseView', () => {
  it('orders locations MAIN first, storage by code, then quarantine and transit, and parses the address', () => {
    const view = warehouseView(warehouseRow(), [
      location('TRANSIT', 'transit'),
      location('B-SHELF', 'storage'),
      location('QUARANTINE', 'quarantine'),
      location('ELSEWHERE', 'storage', OTHER),
      location('MAIN', 'storage'),
      location('A-SHELF', 'storage'),
    ]);
    expect(view.locations.map((l) => l.code)).toEqual([
      'MAIN',
      'A-SHELF',
      'B-SHELF',
      'QUARANTINE',
      'TRANSIT',
    ]);
    expect(WarehouseViewSchema.parse(view)).toEqual(view);
    expect(view.address).toBeNull();

    const address = { line: 'Street 1', city: 'Kathmandu', country: 'NP' };
    expect(warehouseView(warehouseRow(address), []).address).toEqual(address);
  });
});
