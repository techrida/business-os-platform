'use client';

import type { JSX } from 'react';

type LocationKind = 'storage' | 'quarantine' | 'transit';

export interface WarehousePickerProps {
  name: string;
  value: string | null;
  onChange: (warehouseId: string | null) => void;
  disabled?: boolean;
}

export interface LocationPickerProps {
  name: string;
  warehouseId: string | null;
  value: string | null;
  onChange: (locationId: string | null) => void;
  kinds?: readonly LocationKind[];
  disabled?: boolean;
}

export function __resetWarehouseOptionsForTests(): void {}

export function WarehousePicker(_props: WarehousePickerProps): JSX.Element {
  throw new Error('not implemented');
}

export function LocationPicker(_props: LocationPickerProps): JSX.Element {
  throw new Error('not implemented');
}
