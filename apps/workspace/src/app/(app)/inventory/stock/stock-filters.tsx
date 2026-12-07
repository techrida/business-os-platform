'use client';

import { Checkbox } from '@/components/ui/checkbox';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';

import styles from './stock.module.css';

interface WarehouseOption {
  id: string;
  code: string;
  name: string;
}
interface LocationOption {
  id: string;
  warehouseId: string;
  code: string;
}

function WarehouseFilter({
  warehouses,
  value,
}: {
  warehouses: readonly WarehouseOption[];
  value: readonly string[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name="warehouseId"
      label="Warehouse"
      options={warehouses.map((w) => ({ value: w.id, label: `${w.code} ${w.name}` }))}
      value={value}
      onChange={(next) => setParam('warehouseId', next)}
      allLabel="All warehouses"
      pluralLabel="warehouses"
    />
  );
}

function LocationFilter({
  warehouses,
  locations,
  warehouseId,
  value,
}: {
  warehouses: readonly WarehouseOption[];
  locations: readonly LocationOption[];
  warehouseId: readonly string[];
  value: readonly string[];
}) {
  const { setParam } = useFilterNavigation();
  const codeOf = new Map(warehouses.map((w) => [w.id, w.code]));
  const shown =
    warehouseId.length === 0
      ? locations
      : locations.filter((l) => warehouseId.includes(l.warehouseId));
  return (
    <MultiSelect
      name="locationId"
      label="Location"
      options={shown.map((l) => ({
        value: l.id,
        label: `${codeOf.get(l.warehouseId) ?? ''} ${l.code}`,
      }))}
      value={value}
      onChange={(next) => setParam('locationId', next)}
      allLabel="All locations"
      pluralLabel="locations"
    />
  );
}

function CategoryFilter({
  categories,
  value,
}: {
  categories: readonly { id: string; name: string }[];
  value: readonly string[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name="categoryId"
      label="Category"
      options={categories.map((c) => ({ value: c.id, label: c.name }))}
      value={value}
      onChange={(next) => setParam('categoryId', next)}
      allLabel="All categories"
      pluralLabel="categories"
    />
  );
}

function OnlyAvailable({ checked }: { checked: boolean }) {
  const { setParam } = useFilterNavigation();
  return (
    <label className={styles.check}>
      <Checkbox
        checked={checked}
        onCheckedChange={(next) => setParam('onlyAvailable', next ? undefined : 'false')}
      />
      Only items with stock
    </label>
  );
}

/** The search box and filters of the stock list; the URL is the state. */
export function StockFilters({
  warehouses,
  locations,
  categories,
  warehouseId,
  locationId,
  categoryId,
  onlyAvailable,
  rows,
}: {
  warehouses: readonly WarehouseOption[];
  locations: readonly LocationOption[];
  categories: readonly { id: string; name: string }[];
  warehouseId: readonly string[];
  locationId: readonly string[];
  categoryId: readonly string[];
  onlyAvailable: boolean;
  rows: string | undefined;
}) {
  return (
    <FilterBar
      search={{ label: 'Search stock', placeholder: 'Item code, name or batch' }}
      preserve={{ rows }}
    >
      <WarehouseFilter warehouses={warehouses} value={warehouseId} />
      <LocationFilter
        warehouses={warehouses}
        locations={locations}
        warehouseId={warehouseId}
        value={locationId}
      />
      {categories.length > 0 ? <CategoryFilter categories={categories} value={categoryId} /> : null}
      <OnlyAvailable checked={onlyAvailable} />
    </FilterBar>
  );
}
