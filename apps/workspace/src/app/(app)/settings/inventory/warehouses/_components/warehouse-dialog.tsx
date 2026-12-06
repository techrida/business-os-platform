'use client';

import type { WarehouseView } from '@bos/contracts';

type EditableWarehouse = Pick<WarehouseView, 'id' | 'code' | 'name' | 'address' | 'isDefault' | 'version'>;

export function WarehouseDialog(
  _props: { mode: 'create' } | { mode: 'edit'; warehouse: EditableWarehouse },
): never {
  throw new Error('not implemented');
}

export function RetireWarehouseButton(_props: {
  id: string;
  label: string;
  expectedVersion: number;
  isDefault: boolean;
}): never {
  throw new Error('not implemented');
}
