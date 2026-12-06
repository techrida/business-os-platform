'use client';

import type { WarehouseLocationView } from '@bos/contracts';

export function LocationDialog(
  _props:
    | { mode: 'create'; warehouseId: string }
    | { mode: 'edit'; warehouseId: string; location: Pick<WarehouseLocationView, 'id' | 'code' | 'name' | 'version'> },
): never {
  throw new Error('not implemented');
}

export function LocationStatusButton(_props: {
  warehouseId: string;
  location: Pick<WarehouseLocationView, 'id' | 'code' | 'name' | 'kind' | 'status' | 'version'>;
}): never {
  throw new Error('not implemented');
}
