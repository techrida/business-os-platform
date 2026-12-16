'use client';

import { STOCK_TRANSFER_STATUSES } from '@bos/contracts';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';

import { TRANSFER_STATUS_LABEL } from './_lib/model';

function Controls({
  warehouses,
  status,
  warehouseId,
}: {
  warehouses: readonly { id: string; code: string; name: string }[];
  status: readonly string[];
  warehouseId: readonly string[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <MultiSelect
        name="status"
        label="Status"
        options={STOCK_TRANSFER_STATUSES.map((value) => ({
          value,
          label: TRANSFER_STATUS_LABEL[value],
        }))}
        value={status}
        onChange={(values) => setParam('status', values)}
        allLabel="All statuses"
        pluralLabel="statuses"
      />
      <MultiSelect
        name="warehouseId"
        label="Warehouse"
        options={warehouses.map(({ id, code, name }) => ({
          value: id,
          label: `${code} ${name}`,
        }))}
        value={warehouseId}
        onChange={(values) => setParam('warehouseId', values)}
        allLabel="All warehouses"
        pluralLabel="warehouses"
      />
    </>
  );
}

export function TransfersFilters(props: {
  warehouses: readonly { id: string; code: string; name: string }[];
  status: readonly string[];
  warehouseId: readonly string[];
  rows: number | undefined;
}) {
  return (
    <FilterBar
      search={{ label: 'Search transfers', placeholder: 'Number or warehouse' }}
      preserve={{ rows: props.rows === undefined ? undefined : String(props.rows) }}
    >
      <Controls {...props} />
    </FilterBar>
  );
}
