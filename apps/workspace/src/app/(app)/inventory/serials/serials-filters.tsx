'use client';

import { STOCK_SERIAL_STATUSES } from '@bos/contracts';
import Link from 'next/link';

import { ItemPicker } from '@/components/supply/item-picker';
import { STOCK_STATUS_LABELS } from '@/components/supply/stock-status-badge';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';
import { Select } from '@/components/ui/select';
import { hrefWith, type RawParams } from '@/lib/list-params';

import { SERIALS_PATH, WARRANTY_WINDOWS } from './_lib/model';
import styles from './serials.module.css';

const WINDOW_OPTIONS = [
  { value: '', label: 'Any time' },
  ...WARRANTY_WINDOWS.map((days) => ({ value: String(days), label: `${days} days` })),
];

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
      <span className={styles.chosenItem}>
        Item: {itemLabel ?? 'Chosen item'}{' '}
        <Link href={hrefWith(SERIALS_PATH, current, { itemId: undefined, page: undefined })}>
          Clear item
        </Link>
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

function WindowFilter({
  name,
  label,
  value,
}: {
  name: 'warrantyWithin' | 'expiringWithin';
  label: string;
  value: string | undefined;
}) {
  const { setParam } = useFilterNavigation();
  return (
    <Select
      name={name}
      aria-label={label}
      value={value ?? ''}
      options={WINDOW_OPTIONS}
      onChange={(e) => setParam(name, e.target.value || undefined)}
    />
  );
}

function StatusFilter({ status }: { status: readonly string[] }) {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name="status"
      label="Status"
      options={STOCK_SERIAL_STATUSES.map((value) => ({
        value,
        label: STOCK_STATUS_LABELS.serial[value] ?? value,
      }))}
      value={status}
      onChange={(values) => setParam('status', values)}
      allLabel="All statuses"
      pluralLabel="statuses"
    />
  );
}

export type SerialsFiltersProps =
  | {
      view: 'serials';
      status: readonly string[];
      itemId: string | undefined;
      itemLabel: string | undefined;
      warrantyWithin: string | undefined;
      rows: string | undefined;
      current: RawParams;
    }
  | {
      view: 'batches';
      itemId: string | undefined;
      itemLabel: string | undefined;
      expiringWithin: string | undefined;
      rows: string | undefined;
      current: RawParams;
    };

/** The search box and filters of the serial or the batch list; the URL is the state. */
export function SerialsFilters(props: SerialsFiltersProps) {
  if (props.view === 'batches') {
    return (
      <FilterBar
        search={{ label: 'Search batches', placeholder: 'Batch number, item code or name' }}
        preserve={{ rows: props.rows, view: 'batches', itemId: props.itemId }}
      >
        <ItemFilter itemId={props.itemId} itemLabel={props.itemLabel} current={props.current} />
        <WindowFilter name="expiringWithin" label="Expiring within" value={props.expiringWithin} />
      </FilterBar>
    );
  }
  return (
    <FilterBar
      search={{ label: 'Search serial numbers', placeholder: 'Serial number, item code or name' }}
      preserve={{ rows: props.rows, itemId: props.itemId }}
    >
      <StatusFilter status={props.status} />
      <ItemFilter itemId={props.itemId} itemLabel={props.itemLabel} current={props.current} />
      <WindowFilter
        name="warrantyWithin"
        label="Warranty ending within"
        value={props.warrantyWithin}
      />
    </FilterBar>
  );
}
