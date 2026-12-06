'use client';
import { PROJECT_STATUSES } from '@bos/contracts/constants';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { Select, type SelectOption } from '@/components/ui/select';
import { STATUS_LABEL } from '../_lib/model';

function Filter({
  name,
  label,
  value,
  options,
}: {
  name: string;
  label: string;
  value?: string | undefined;
  options: SelectOption[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <Select
      name={name}
      aria-label={label}
      value={value ?? ''}
      options={[
        { value: '', label: label === 'Status' ? 'All statuses' : `All ${label.toLowerCase()}s` },
        ...options,
        ...(value && !options.some((option) => option.value === value)
          ? [{ value, label: 'Unavailable' }]
          : []),
      ]}
      onChange={(event) => setParam(name, event.target.value)}
    />
  );
}
export function ProjectFilters({
  values,
  managers,
  customers,
  rows,
}: {
  values: {
    status?: string | undefined;
    projectManagerUserId?: string | undefined;
    customerPartyId?: string | undefined;
  };
  managers: SelectOption[];
  customers: SelectOption[];
  rows: number;
}) {
  return (
    <FilterBar
      preserve={{ rows: rows === 25 ? undefined : String(rows) }}
      search={{ label: 'Search projects', placeholder: 'Search code or name' }}
    >
      <Filter
        name="status"
        label="Status"
        value={values.status}
        options={PROJECT_STATUSES.map((value) => ({ value, label: STATUS_LABEL[value] }))}
      />
      <Filter
        name="projectManagerUserId"
        label="Project manager"
        value={values.projectManagerUserId}
        options={managers}
      />
      <Filter
        name="customerPartyId"
        label="Customer"
        value={values.customerPartyId}
        options={customers}
      />
    </FilterBar>
  );
}
