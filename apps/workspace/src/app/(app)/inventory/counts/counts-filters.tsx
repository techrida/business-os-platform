'use client';

import { STOCK_COUNT_STATUSES } from '@bos/contracts';

import {
  StatusWarehouseFilters,
  type WarehouseFilterOption,
} from '@/components/supply/status-warehouse-filters';

import { STOCK_COUNT_STATUS_LABEL } from './_lib/model';

export function CountsFilters(props: {
  status: readonly string[];
  warehouseId: readonly string[];
  warehouses: readonly WarehouseFilterOption[];
  rows: number | undefined;
}) {
  return (
    <StatusWarehouseFilters
      {...props}
      statuses={STOCK_COUNT_STATUSES}
      statusLabels={STOCK_COUNT_STATUS_LABEL}
      search={{ label: 'Search by number', placeholder: 'Count number' }}
    />
  );
}
