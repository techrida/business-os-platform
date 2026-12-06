// Warehouse rules (unit S21): audit entity names, the three locations every warehouse starts with, and the row to
// view mappers.
import { PrintAddressSchema, type WarehouseLocationView, type WarehouseView } from '@bos/contracts';
import type { warehouseLocations, warehouses } from '@bos/db';

export const WAREHOUSE_AUDIT_ENTITY = 'warehouses';
export const WAREHOUSE_LOCATION_AUDIT_ENTITY = 'warehouse_locations';

/** The three locations every warehouse is created with (plan/names/supply/tables.md 2.5). */
export const DEFAULT_LOCATIONS = [
  { code: 'MAIN', name: 'Main', kind: 'storage' },
  { code: 'QUARANTINE', name: 'Quarantine', kind: 'quarantine' },
  { code: 'TRANSIT', name: 'In transit', kind: 'transit' },
] as const;

const KIND_RANK: Record<string, number> = { storage: 0, quarantine: 1, transit: 2 };

export function locationView(row: typeof warehouseLocations.$inferSelect): WarehouseLocationView {
  return {
    id: row.id,
    warehouseId: row.warehouseId,
    code: row.code,
    name: row.name,
    kind: row.kind,
    status: row.status,
    version: row.version,
  };
}

export function warehouseView(
  row: typeof warehouses.$inferSelect,
  locations: readonly (typeof warehouseLocations.$inferSelect)[],
): WarehouseView {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    address: PrintAddressSchema.nullable().parse(row.address ?? null),
    status: row.status,
    isDefault: row.isDefault,
    version: row.version,
    locations: locations
      .filter((l) => l.warehouseId === row.id)
      .sort(compareLocations)
      .map(locationView),
  };
}

/** Location order everywhere: MAIN first, then storage by code, then QUARANTINE, then TRANSIT. */
export function compareLocations(
  a: { kind: string; code: string },
  b: { kind: string; code: string },
): number {
  const byKind = (KIND_RANK[a.kind] ?? 3) - (KIND_RANK[b.kind] ?? 3);
  if (byKind !== 0) return byKind;
  if (a.kind === 'storage') {
    if (a.code === 'MAIN' && b.code !== 'MAIN') return -1;
    if (b.code === 'MAIN' && a.code !== 'MAIN') return 1;
  }
  return a.code.localeCompare(b.code, 'en', { sensitivity: 'base' });
}
