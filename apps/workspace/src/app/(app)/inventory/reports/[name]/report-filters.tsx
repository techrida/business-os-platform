'use client';

import { ItemPicker } from '@/components/supply/item-picker';
import { ReportDayFilter, ReportMultiFilter } from '@/components/supply/report-filters';
import { Field, Input } from '@/components/ui/field';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import type { MultiSelectOption } from '@/components/ui/multi-select';
import type { ReportPageMeta } from '../_lib/model';

export function InventoryReportFilters(props: {
  filters: ReportPageMeta['filters'];
  asOf: string | undefined;
  from: string | undefined;
  to: string | undefined;
  warehouseId: readonly string[];
  categoryId: readonly string[];
  itemId: string | undefined;
  withinDays: string | undefined;
  warehouseOptions: readonly MultiSelectOption[] | null;
  categoryOptions: readonly MultiSelectOption[] | null;
  rows: string | undefined;
}): React.JSX.Element {
  return (
    <FilterBar preserve={{ rows: props.rows }}>
      {props.filters.asOf ? <ReportDayFilter name="asOf" label="As of" value={props.asOf} /> : null}
      {props.filters.dates ? (
        <>
          <ReportDayFilter name="from" label="From" value={props.from} />
          <ReportDayFilter name="to" label="To" value={props.to} />
        </>
      ) : null}
      {props.filters.warehouse && props.warehouseOptions !== null ? (
        <ReportMultiFilter
          name="warehouseId"
          label="Warehouse"
          allLabel="All warehouses"
          pluralLabel="warehouses"
          value={props.warehouseId}
          options={props.warehouseOptions}
        />
      ) : null}
      {props.filters.category && props.categoryOptions !== null ? (
        <ReportMultiFilter
          name="categoryId"
          label="Category"
          allLabel="All categories"
          pluralLabel="categories"
          value={props.categoryId}
          options={props.categoryOptions}
        />
      ) : null}
      {props.filters.item ? <ItemFilter itemId={props.itemId} /> : null}
      {props.filters.withinDays ? <WithinDays value={props.withinDays} /> : null}
    </FilterBar>
  );
}

function ItemFilter({ itemId }: { itemId: string | undefined }) {
  const { setParam } = useFilterNavigation();
  return (
    <ItemPicker
      name="itemId"
      value={itemId ?? null}
      only="stock"
      label="Item"
      onChange={(id) => setParam('itemId', id ?? undefined)}
    />
  );
}

function WithinDays({ value }: { value: string | undefined }) {
  const { setParam } = useFilterNavigation();
  return (
    <Field label="Ending within (days)">
      {(control) => (
        <Input
          {...control}
          type="number"
          name="withinDays"
          min={1}
          max={730}
          placeholder="90"
          defaultValue={value ?? ''}
          onChange={(event) => setParam('withinDays', event.target.value || undefined)}
        />
      )}
    </Field>
  );
}
