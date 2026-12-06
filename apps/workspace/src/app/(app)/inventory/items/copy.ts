// Words of the item catalogue screens, shared by the pages, the actions and the item picker.
export const ITEM_TYPE_LABEL = {
  stock: 'Stock item',
  non_stock: 'Non-stock item',
  service: 'Service',
} as const;
export const TRACKING_LABEL = {
  none: 'Not tracked',
  serial: 'Serial numbers',
  batch: 'Batches',
} as const;
export const CATALOG_STATUS_LABEL = { active: 'Active', retired: 'Retired' } as const;
export const DUPLICATE_ITEM_CODE = 'That code is already used by another item.';
export const DUPLICATE_CATEGORY_CODE = 'That code is already used by another category.';
export const DUPLICATE_PRICE_DATE = 'A price in this currency already starts on that date.';
export const RETIRE_ITEM_TEXT =
  'It is no longer offered on new documents. Documents that already name it keep it.';
export const NO_ITEM_ACCESS = 'Your roles do not include the item list.';
export const ITEM_PICKER_PLACEHOLDER = 'Search items by code or name';
export const ITEM_PAGE_SIZE = 25;
