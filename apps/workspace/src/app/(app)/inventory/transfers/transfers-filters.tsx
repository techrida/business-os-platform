'use client';

import { STOCK_TRANSFER_STATUSES } from '@bos/contracts';

import {
  StatusWarehouseFilters,
  type WarehouseFilterOption,
} from '@/components/supply/status-warehouse-filters';

import { TRANSFER_STATUS_LABEL } from './_lib/model';

export function TransfersFilters(props: {
  warehouses: readonly WarehouseFilterOption[];
  status: readonly string[];
  warehouseId: readonly string[];
  rows: number | undefined;
}) {
  return (
    <StatusWarehouseFilters
      {...props}
      statuses={STOCK_TRANSFER_STATUSES}
      statusLabels={TRANSFER_STATUS_LABEL}
      search={{ label: 'Search transfers', placeholder: 'Number or warehouse' }}
    />
  );
}
