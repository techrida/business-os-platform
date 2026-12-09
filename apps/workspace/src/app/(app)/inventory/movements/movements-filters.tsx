'use client';

import { STOCK_MOVEMENT_TYPES } from '@bos/contracts';
import Link from 'next/link';
import { useState } from 'react';

import { DatePicker } from '@/components/ui/date-picker';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';
import { ItemPicker } from '@/components/supply/item-picker';
import { hrefWith, type RawParams } from '@/lib/list-params';

import { MOVEMENTS_PATH, MOVEMENT_TYPE_LABEL } from '../stock/_lib/model';
import styles from './movements.module.css';

interface WarehouseOption {
  id: string;
  code: string;
  name: string;
}

/** One end of the date range. Follows the URL when it changes under it (back/forward, Clear filters). */
function DayFilter({
  name,
  label,
  value,
  min,
  max,
}: {
  name: 'from' | 'to';
  label: string;
  value: string;
  min?: string | undefined;
  max?: string | undefined;
}) {
  const { setParam } = useFilterNavigation();
  const [day, setDay] = useState(value);
  const [seen, setSeen] = useState(value);
  // The last day sent to the URL: a change back to the server's value must still navigate while an
  // earlier request is in flight.
  const [requested, setRequested] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDay(value);
    setRequested(value);
  }
  return (
    <DatePicker
      name={name}
      aria-label={label}
      // A filter bar holds a row of controls; a line under one would push it out of line.
      showBs={false}
      value={day}
      min={min || undefined}
      max={max || undefined}
      onChange={(next) => {
        setDay(next);
        // '' is a cleared date; a half-typed one never reaches here.
        if (next !== requested) {
          setRequested(next);
          setParam(name, next || undefined);
        }
      }}
    />
  );
}

function ItemFilter({
  itemId,
  itemLabel,
  current,
}: {
  itemId: string | undefined;
  itemLabel: string | undefined;
  current: RawParams;
}) {
  const { setParam } = useFilterNavigation();
  if (itemId !== undefined) {
    return (
      <span className={styles.item}>
        Item: {itemLabel}{' '}
        <Link href={hrefWith(MOVEMENTS_PATH, current, { itemId: undefined })}>Clear item</Link>
      </span>
    );
  }
  return (
    <ItemPicker
      name="itemId"
      value={null}
      only="stock"
      label="Item"
      onChange={(id) => setParam('itemId', id ?? undefined)}
    />
  );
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

function TypeFilter({ value }: { value: readonly string[] }) {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name="movementType"
      label="Type"
      options={STOCK_MOVEMENT_TYPES.map((t) => ({ value: t, label: MOVEMENT_TYPE_LABEL[t] }))}
      value={value}
      onChange={(next) => setParam('movementType', next)}
      allLabel="All types"
      pluralLabel="types"
    />
  );
}

/** The filters of the movement list; the URL is the state, so there is no Apply button. */
export function MovementsFilters({
  warehouses,
  warehouseId,
  movementType,
  itemId,
  itemLabel,
  from,
  to,
  rows,
  current,
}: {
  warehouses: readonly WarehouseOption[];
  warehouseId: readonly string[];
  movementType: readonly string[];
  itemId: string | undefined;
  itemLabel: string | undefined;
  from: string;
  to: string;
  rows: string | undefined;
  current: RawParams;
}) {
  return (
    <FilterBar preserve={{ rows, itemId }}>
      <ItemFilter itemId={itemId} itemLabel={itemLabel} current={current} />
      <WarehouseFilter warehouses={warehouses} value={warehouseId} />
      <TypeFilter value={movementType} />
      <DayFilter name="from" label="From" value={from} max={to} />
      <DayFilter name="to" label="To" value={to} min={from} />
    </FilterBar>
  );
}
