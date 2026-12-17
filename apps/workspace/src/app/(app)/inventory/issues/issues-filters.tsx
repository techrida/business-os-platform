'use client';

import { STOCK_ISSUE_PURPOSES, STOCK_ISSUE_STATUSES } from '@bos/contracts';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';

import { ISSUE_PURPOSE_LABEL, ISSUE_STATUS_LABEL } from './_lib/model';

function Controls({ status, purpose }: { status: readonly string[]; purpose: readonly string[] }) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <MultiSelect
        name="status"
        label="Status"
        options={STOCK_ISSUE_STATUSES.map((value) => ({ value, label: ISSUE_STATUS_LABEL[value] }))}
        value={status}
        onChange={(values) => setParam('status', values)}
        allLabel="All statuses"
        pluralLabel="statuses"
      />
      <MultiSelect
        name="purpose"
        label="Purpose"
        options={STOCK_ISSUE_PURPOSES.map((value) => ({
          value,
          label: ISSUE_PURPOSE_LABEL[value],
        }))}
        value={purpose}
        onChange={(values) => setParam('purpose', values)}
        allLabel="All purposes"
        pluralLabel="purposes"
      />
    </>
  );
}

export function IssuesFilters(props: {
  status: readonly string[];
  purpose: readonly string[];
  rows: number | undefined;
}) {
  return (
    <FilterBar
      search={{ label: 'Search issues', placeholder: 'Number, project or department' }}
      preserve={{ rows: props.rows === undefined ? undefined : String(props.rows) }}
    >
      <Controls {...props} />
    </FilterBar>
  );
}
