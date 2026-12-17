'use client';

import { DELIVERY_ORDER_STATUSES } from '@bos/contracts';

import {
  StatusWarehouseFilters,
  type WarehouseFilterOption,
} from '@/components/supply/status-warehouse-filters';

import { DELIVERY_STATUS_LABEL } from './_lib/model';

export function DeliveriesFilters(props: {
  warehouses: readonly WarehouseFilterOption[];
  status: readonly string[];
  warehouseId: readonly string[];
  rows: number | undefined;
}) {
  return (
    <StatusWarehouseFilters
      {...props}
      statuses={DELIVERY_ORDER_STATUSES}
      statusLabels={DELIVERY_STATUS_LABEL}
      search={{ label: 'Search delivery orders', placeholder: 'Number, sales order or customer' }}
    />
  );
}
