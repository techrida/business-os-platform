'use client';

import { CATALOG_ITEM_TYPES, CATALOG_STATUSES } from '@bos/contracts';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect, type MultiSelectOption } from '@/components/ui/multi-select';

import { CATALOG_STATUS_LABEL, ITEM_TYPE_LABEL } from './copy';

function Controls({
  itemType,
  status,
  categoryId,
  categories,
}: {
  itemType: readonly string[];
  status: readonly string[];
  categoryId: readonly string[];
  categories: readonly MultiSelectOption[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <MultiSelect
        name="itemType"
        label="Type"
        options={CATALOG_ITEM_TYPES.map((value) => ({ value, label: ITEM_TYPE_LABEL[value] }))}
        value={itemType}
        onChange={(values) => setParam('itemType', values)}
        allLabel="All types"
        pluralLabel="types"
      />
      <MultiSelect
        name="categoryId"
        label="Category"
        options={categories}
        value={categoryId}
        onChange={(values) => setParam('categoryId', values)}
        allLabel="All categories"
        pluralLabel="categories"
      />
      <MultiSelect
        name="status"
        label="Status"
        options={CATALOG_STATUSES.map((value) => ({ value, label: CATALOG_STATUS_LABEL[value] }))}
        value={status}
        onChange={(values) => setParam('status', values)}
        allLabel="All statuses"
        pluralLabel="statuses"
      />
    </>
  );
}

/** The search box and filters of the item list; the URL is the state. */
export function ItemsFilters({
  itemType,
  status,
  categoryId,
  categories,
  rows,
}: {
  itemType: readonly string[];
  status: readonly string[];
  categoryId: readonly string[];
  /** The categories to filter by, as name options. */
  categories: readonly MultiSelectOption[];
  /** Kept in the URL by a no-JavaScript submit. */
  rows: number | undefined;
}) {
  return (
    <FilterBar
      search={{ label: 'Search items', placeholder: 'Code, name, brand or model' }}
      preserve={{ rows: rows === undefined ? undefined : String(rows) }}
    >
      <Controls
        itemType={itemType}
        status={status}
        categoryId={categoryId}
        categories={categories}
      />
    </FilterBar>
  );
}
