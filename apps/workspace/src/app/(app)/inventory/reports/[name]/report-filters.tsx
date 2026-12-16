'use client';

import { useState } from 'react';

import { ItemPicker } from '@/components/supply/item-picker';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input } from '@/components/ui/field';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect, type MultiSelectOption } from '@/components/ui/multi-select';
import type { ReportPageMeta } from '../_lib/model';

function Day({
  name,
  label,
  value,
}: {
  name: 'asOf' | 'from' | 'to';
  label: string;
  value: string | undefined;
}) {
  const { setParam } = useFilterNavigation();
  const current = value ?? '';
  const [day, setDay] = useState(current);
  const [seen, setSeen] = useState(current);
  const [requested, setRequested] = useState(current);
  if (seen !== current) {
    setSeen(current);
    setDay(current);
    setRequested(current);
  }
  return (
    <Field label={label}>
      {(control) => (
        <DatePicker
          {...control}
          name={name}
          showBs={false}
          value={day}
          onChange={(next) => {
            setDay(next);
            if (next !== requested) {
              setRequested(next);
              setParam(name, next || undefined);
            }
          }}
        />
      )}
    </Field>
  );
}

function WarehouseFilter({
  value,
  options,
}: {
  value: readonly string[];
  options: readonly MultiSelectOption[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name="warehouseId"
      label="Warehouse"
      options={options}
      value={value}
      onChange={(values) => setParam('warehouseId', values)}
      allLabel="All warehouses"
      pluralLabel="warehouses"
    />
  );
}

function CategoryFilter({
  value,
  options,
}: {
  value: readonly string[];
  options: readonly MultiSelectOption[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name="categoryId"
      label="Category"
      options={options}
      value={value}
      onChange={(values) => setParam('categoryId', values)}
      allLabel="All categories"
      pluralLabel="categories"
    />
  );
}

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
      {props.filters.asOf ? <Day name="asOf" label="As of" value={props.asOf} /> : null}
      {props.filters.dates ? (
        <>
          <Day name="from" label="From" value={props.from} />
          <Day name="to" label="To" value={props.to} />
        </>
      ) : null}
      {props.filters.warehouse && props.warehouseOptions !== null ? (
        <WarehouseFilter value={props.warehouseId} options={props.warehouseOptions} />
      ) : null}
      {props.filters.category && props.categoryOptions !== null ? (
        <CategoryFilter value={props.categoryId} options={props.categoryOptions} />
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
