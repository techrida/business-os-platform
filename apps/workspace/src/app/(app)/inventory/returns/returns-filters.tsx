'use client';

import {
  CUSTOMER_RETURN_STATUSES,
  VENDOR_RETURN_STATUSES,
  type StockReturnKind,
} from '@bos/contracts';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';

import { CUSTOMER_RETURN_STATUS_LABEL, VENDOR_RETURN_STATUS_LABEL } from './_lib/model';

function Controls({ kind, status }: { kind: StockReturnKind; status: readonly string[] }) {
  const { setParam } = useFilterNavigation();
  const statuses: readonly string[] =
    kind === 'customer' ? CUSTOMER_RETURN_STATUSES : VENDOR_RETURN_STATUSES;
  const labels: Readonly<Record<string, string>> =
    kind === 'customer' ? CUSTOMER_RETURN_STATUS_LABEL : VENDOR_RETURN_STATUS_LABEL;
  return (
    <MultiSelect
      name="status"
      label="Status"
      options={statuses.map((value) => ({ value, label: labels[value] ?? value }))}
      value={status}
      onChange={(values) => setParam('status', values)}
      allLabel="All statuses"
      pluralLabel="statuses"
    />
  );
}

export function ReturnsFilters(props: {
  kind: StockReturnKind;
  status: readonly string[];
  rows: number | undefined;
}) {
  return (
    <FilterBar
      search={{ label: 'Search by number', placeholder: 'Return number' }}
      preserve={{ rows: props.rows === undefined ? undefined : String(props.rows) }}
    >
      <Controls kind={props.kind} status={props.status} />
    </FilterBar>
  );
}
