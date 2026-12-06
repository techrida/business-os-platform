// Warehouse rules (unit S21): audit entity names, the three locations every warehouse starts with, and the row to
// view mappers.
import type { WarehouseLocationView, WarehouseView } from '@bos/contracts';
import type { warehouseLocations, warehouses } from '@bos/db';

export const WAREHOUSE_AUDIT_ENTITY = 'warehouses';
export const WAREHOUSE_LOCATION_AUDIT_ENTITY = 'warehouse_locations';

/** The three locations every warehouse is created with (plan/names/supply/tables.md 2.5). */
export const DEFAULT_LOCATIONS = [
  { code: 'MAIN', name: 'Main', kind: 'storage' },
  { code: 'QUARANTINE', name: 'Quarantine', kind: 'quarantine' },
  { code: 'TRANSIT', name: 'In transit', kind: 'transit' },
] as const;

export function locationView(_row: typeof warehouseLocations.$inferSelect): WarehouseLocationView {
  throw new Error('not implemented');
}

export function warehouseView(
  _row: typeof warehouses.$inferSelect,
  _locations: readonly (typeof warehouseLocations.$inferSelect)[],
): WarehouseView {
  throw new Error('not implemented');
}

/** Location order everywhere: MAIN first, then storage by code, then QUARANTINE, then TRANSIT. */
export function compareLocations(
  _a: { kind: string; code: string },
  _b: { kind: string; code: string },
): number {
  throw new Error('not implemented');
}
