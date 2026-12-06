'use client';
// The shared item field: one search-as-you-type box over active catalogue items. Other lanes put it on their lines
// (purchase requests, orders, deliveries) and get back the chosen item with its type, tracking and unit.
import { useCallback, useRef, type JSX } from 'react';

import { PickExisting, type PickSearcher } from '@/app/(app)/procurement/pick-existing';
import { ITEM_PICKER_PLACEHOLDER } from '@/app/(app)/inventory/items/copy';
import { Field } from '@/components/ui/field';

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

export function ItemPicker({
  name,
  value,
  onChange,
  only,
  disabled,
  label,
}: ItemPickerProps): JSX.Element {
  // Every item the search has answered, so the chosen one hands back its full option.
  const seen = useRef(new Map<string, ItemPickerOption>());
  const searcher = useCallback<PickSearcher>(
    async (query, signal) => {
      const res = await fetch(
        `/inventory/item-search?q=${encodeURIComponent(query)}${only ? `&only=${only}` : ''}`,
        { signal, cache: 'no-store' },
      );
      if (!res.ok) throw new Error(`Item search failed with ${res.status}`);
      const body = (await res.json()) as { items?: ItemPickerOption[] };
      return (body.items ?? []).map((item) => {
        seen.current.set(item.id, item);
        return { id: item.id, label: `${item.code} ${item.name}`, description: item.unitCode };
      });
    },
    [only],
  );

  return (
    <Field label={label ?? 'Item'}>
      {(control) => (
        <PickExisting
          control={control}
          name={name}
          options={[]}
          value={value ?? ''}
          onChange={(id) => {
            if (id === '') onChange(null, null);
            else onChange(id, seen.current.get(id) ?? null);
          }}
          placeholder={ITEM_PICKER_PLACEHOLDER}
          noMatchText="No active item matches."
          search={searcher}
          disabled={disabled}
        />
      )}
    </Field>
  );
}
