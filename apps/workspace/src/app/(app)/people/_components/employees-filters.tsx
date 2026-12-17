'use client';

import { EMPLOYEE_STATUSES } from '@bos/contracts';
import { EMPLOYEE_STATUS_LABELS } from '@/components/people/labels/people';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';

function StatusFilter({ status }: { status: readonly string[] }) {
  const { setParam } = useFilterNavigation();
  return (
    <MultiSelect
      name="status"
      label="Status"
      options={EMPLOYEE_STATUSES.map((value) => ({
        value,
        label: EMPLOYEE_STATUS_LABELS[value],
      }))}
      value={status}
      onChange={(next) => setParam('status', next)}
      allLabel="All statuses"
      pluralLabel="statuses"
    />
  );
}

export function EmployeesFilters({
  status,
  rows,
  incomplete,
}: {
  status: readonly string[];
  rows: string | undefined;
  incomplete: boolean;
}) {
  return (
    <FilterBar
      search={{ label: 'Search employees', placeholder: 'Search by name or number' }}
      preserve={{ rows, incomplete: incomplete ? 'true' : undefined }}
    >
      <StatusFilter status={status} />
    </FilterBar>
  );
}
