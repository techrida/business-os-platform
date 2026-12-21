'use client';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { MultiSelect } from '@/components/ui/multi-select';

export interface WarehouseFilterOption {
  id: string;
  code: string;
  name: string;
}

function Controls({
  statuses,
  statusLabels,
  warehouses,
  status,
  warehouseId,
}: {
  statuses: readonly string[];
  statusLabels: Readonly<Record<string, string>>;
  warehouses: readonly WarehouseFilterOption[];
  status: readonly string[];
  warehouseId: readonly string[];
}) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <MultiSelect
        name="status"
        label="Status"
        options={statuses.map((value) => ({ value, label: statusLabels[value] ?? value }))}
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

export function StatusWarehouseFilters({
  statuses,
  statusLabels,
  search,
  warehouses,
  status,
  warehouseId,
  rows,
}: {
  statuses: readonly string[];
  statusLabels: Readonly<Record<string, string>>;
  search: { label: string; placeholder: string };
  warehouses: readonly WarehouseFilterOption[];
  status: readonly string[];
  warehouseId: readonly string[];
  rows: number | undefined;
}) {
  return (
    <FilterBar search={search} preserve={{ rows: rows === undefined ? undefined : String(rows) }}>
      <Controls
        statuses={statuses}
        statusLabels={statusLabels}
        warehouses={warehouses}
        status={status}
        warehouseId={warehouseId}
      />
    </FilterBar>
  );
}
