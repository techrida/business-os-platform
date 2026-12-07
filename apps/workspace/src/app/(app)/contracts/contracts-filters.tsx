'use client';

import { CONTRACT_TYPE_LABELS } from '@/app/(app)/settings/documents/templates/_components/labels';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { Select } from '@/components/ui/select';

import { CONTRACT_STATUS_LABELS } from './_lib/model';

function Controls({ type, status }: { type: string | undefined; status: string | undefined }) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <Select
        name="type"
        aria-label="Type"
        value={type ?? ''}
        onChange={(e) => setParam('type', e.target.value === '' ? [] : [e.target.value])}
      >
        <option value="">All types</option>
        {Object.entries(CONTRACT_TYPE_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
      <Select
        name="status"
        aria-label="Status"
        value={status ?? ''}
        onChange={(e) => setParam('status', e.target.value === '' ? [] : [e.target.value])}
      >
        <option value="">All statuses</option>
        {Object.entries(CONTRACT_STATUS_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
    </>
  );
}

export function ContractsFilters({
  type,
  status,
  view,
  rows,
}: {
  type: string | undefined;
  status: string | undefined;
  view: string;
  rows: number;
}) {
  return (
    <FilterBar
      search={{ label: 'Search contracts', placeholder: 'Search number or title' }}
      preserve={{ view, rows: String(rows) }}
    >
      <Controls type={type} status={status} />
    </FilterBar>
  );
}
