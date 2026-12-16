'use client';

import { STOCK_COUNT_STATUSES } from '@bos/contracts';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';

import { STOCK_COUNT_STATUS_LABEL } from './_lib/model';

interface WarehouseOption {
  id: string;
  code: string;
  name: string;
}

function Controls({
  status,
  warehouseId,
  warehouses,
}: {
  status: readonly string[];
  warehouseId: readonly string[];
  warehouses: readonly WarehouseOption[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <MultiSelect
        name="status"
        label="Status"
        options={STOCK_COUNT_STATUSES.map((value) => ({
          value,
          label: STOCK_COUNT_STATUS_LABEL[value],
        }))}
        value={status}
        onChange={(values) => setParam('status', values)}
        allLabel="All statuses"
        pluralLabel="statuses"
      />
      <MultiSelect
        name="warehouseId"
        label="Warehouse"
        options={warehouses.map(({ id, code, name }) => ({ value: id, label: `${code} ${name}` }))}
        value={warehouseId}
        onChange={(values) => setParam('warehouseId', values)}
        allLabel="All warehouses"
        pluralLabel="warehouses"
      />
    </>
  );
}

export function CountsFilters({
  status,
  warehouseId,
  warehouses,
  rows,
}: {
  status: readonly string[];
  warehouseId: readonly string[];
  warehouses: readonly WarehouseOption[];
  rows: number | undefined;
}) {
  return (
    <FilterBar
      search={{ label: 'Search by number', placeholder: 'Count number' }}
      preserve={{ rows: rows === undefined ? undefined : String(rows) }}
    >
      <Controls status={status} warehouseId={warehouseId} warehouses={warehouses} />
    </FilterBar>
  );
}
