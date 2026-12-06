'use client';

import type { ReactElement } from 'react';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect, type MultiSelectOption } from '@/components/ui/multi-select';

function StatusSelect({
  options,
  value,
}: {
  options: readonly MultiSelectOption[];
  value: readonly string[];
}): ReactElement {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name="status"
      label="Status"
      options={options}
      value={value}
      onChange={(next) => setParam('status', next)}
      allLabel="All statuses"
      pluralLabel="statuses"
    />
  );
}

/** Search and status for a list page; every change goes to the URL and the server re-renders. */
export function SearchStatusFilters({
  search,
  statusOptions,
  status,
  rows,
}: {
  search: { label: string; placeholder: string };
  statusOptions: readonly MultiSelectOption[];
  status: readonly string[];
  /** Kept when the form is submitted without JavaScript. */
  rows: string | undefined;
}): ReactElement {
  return (
    <FilterBar search={search} preserve={{ rows }}>
      <StatusSelect options={statusOptions} value={status} />
    </FilterBar>
  );
}
