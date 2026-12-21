'use client';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { Select } from '@/components/ui/select';

function SalaryFilter({ hasSalary }: { hasSalary: string | undefined }) {
  const { setParam } = useFilterNavigation();
  return (
    <Select
      name="hasSalary"
      aria-label="Salary"
      defaultValue={hasSalary ?? ''}
      onChange={(event) => setParam('hasSalary', event.target.value)}
    >
      <option value="">All employees</option>
      <option value="true">Has a salary</option>
      <option value="false">No salary yet</option>
    </Select>
  );
}

export function PayrollEmployeeFilters({ hasSalary }: { hasSalary: string | undefined }) {
  return (
    <FilterBar
      search={{
        name: 'q',
        label: 'Name or employee number',
        placeholder: 'Name or employee number',
      }}
    >
      <SalaryFilter hasSalary={hasSalary} />
    </FilterBar>
  );
}
