'use client';

import type { JSX } from 'react';

export interface ItemPickerOption {
  id: string;
  code: string;
  name: string;
  itemType: 'stock' | 'non_stock' | 'service';
  tracking: 'none' | 'serial' | 'batch';
  unitCode: string;
}

export interface ItemPickerProps {
  name: string;
  value: string | null;
  onChange: (itemId: string | null, item: ItemPickerOption | null) => void;
  only?: 'sold' | 'purchased' | 'stock';
  disabled?: boolean;
  label?: string;
}

export function ItemPicker(_props: ItemPickerProps): JSX.Element {
  throw new Error('not implemented');
}
