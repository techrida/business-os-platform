'use client';

import { STOCK_ADJUSTMENT_REASON_CODES, STOCK_ADJUSTMENT_STATUSES } from '@bos/contracts';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';

import { STOCK_ADJUSTMENT_REASON_LABEL, STOCK_ADJUSTMENT_STATUS_LABEL } from './_lib/model';

function Controls({ status, reason }: { status: readonly string[]; reason: readonly string[] }) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <MultiSelect
        name="status"
        label="Status"
        options={STOCK_ADJUSTMENT_STATUSES.map((value) => ({
          value,
          label: STOCK_ADJUSTMENT_STATUS_LABEL[value],
        }))}
        value={status}
        onChange={(values) => setParam('status', values)}
        allLabel="All statuses"
        pluralLabel="statuses"
      />
      <MultiSelect
        name="reasonCode"
        label="Reason"
        options={STOCK_ADJUSTMENT_REASON_CODES.map((value) => ({
          value,
          label: STOCK_ADJUSTMENT_REASON_LABEL[value],
        }))}
        value={reason}
        onChange={(values) => setParam('reasonCode', values)}
        allLabel="All reasons"
        pluralLabel="reasons"
      />
    </>
  );
}

export function AdjustmentsFilters(props: {
  status: readonly string[];
  reason: readonly string[];
  rows: number | undefined;
}) {
  return (
    <FilterBar
      search={{ label: 'Search by number', placeholder: 'Adjustment number' }}
      preserve={{ rows: props.rows === undefined ? undefined : String(props.rows) }}
    >
      <Controls status={props.status} reason={props.reason} />
    </FilterBar>
  );
}
