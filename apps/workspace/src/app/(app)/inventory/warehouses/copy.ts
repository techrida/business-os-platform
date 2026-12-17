// Texts and limits of Inventory > Warehouses (unit S21).
export const WAREHOUSE_CODE_MAX = 20;
export const WAREHOUSE_NAME_MAX = 120;
export const ADDRESS_LINE_MAX = 500;
export const ADDRESS_CITY_MAX = 100;
export const DUPLICATE_WAREHOUSE_CODE = 'That code is already used by another warehouse.';
export const DUPLICATE_LOCATION_CODE = 'That code is already used in this warehouse.';
export const RETIRE_WAREHOUSE_TEXT =
  'It is no longer offered when stock is received or moved. Its history stays.';
export const DEFAULT_CANNOT_RETIRE =
  'The default warehouse cannot be retired. Make another warehouse the default first.';
export const SPECIAL_LOCATION_FIXED =
  'Every warehouse keeps its quarantine and in-transit locations.';
export const STATUS_LABEL = { active: 'Active', retired: 'Retired' } as const;
export const KIND_LABEL = {
  storage: 'Storage',
  quarantine: 'Quarantine',
  transit: 'In transit',
} as const;
