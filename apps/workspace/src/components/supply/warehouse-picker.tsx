'use client';

// The warehouse and location choosers other Supply screens put in their forms (unit S21). Both read the active
// warehouses and their active locations once per page load from /inventory/warehouse-options.
import { useEffect, useState, type JSX } from 'react';

import { Select, type SelectOption } from '@/components/ui/select';

type LocationKind = 'storage' | 'quarantine' | 'transit';

interface WarehouseOption {
  id: string;
  code: string;
  name: string;
  isDefault: boolean;
  locations: { id: string; code: string; name: string; kind: LocationKind }[];
}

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
  label?: string;
  kinds?: readonly LocationKind[];
  disabled?: boolean;
}

let pending: Promise<WarehouseOption[]> | null = null;

function loadOptions(): Promise<WarehouseOption[]> {
  pending ??= fetch('/inventory/warehouse-options', { cache: 'no-store' })
    .then(async (res) => {
      if (!res.ok) throw new Error(`warehouse options failed with ${res.status}`);
      return ((await res.json()) as { warehouses: WarehouseOption[] }).warehouses;
    })
    .catch((error: unknown) => {
      // A failed load may be retried by the next picker that mounts.
      pending = null;
      throw error;
    });
  return pending;
}

/** Test seam: forget the loaded options so each test fetches again. */
export function __resetWarehouseOptionsForTests(): void {
  pending = null;
}

function useWarehouseOptions(): { options: WarehouseOption[] | null; failed: boolean } {
  const [state, setState] = useState<{ options: WarehouseOption[] | null; failed: boolean }>({
    options: null,
    failed: false,
  });
  useEffect(() => {
    let live = true;
    loadOptions().then(
      (options) => {
        if (live) setState({ options, failed: false });
      },
      () => {
        if (live) setState({ options: null, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return state;
}

/** The single option a box shows while the warehouses load or after they failed to. */
function statusOption(failed: boolean): SelectOption[] {
  return [{ value: '', label: failed ? 'Warehouses did not load' : 'Loading warehouses...' }];
}

export function WarehousePicker({
  name,
  value,
  onChange,
  disabled,
}: WarehousePickerProps): JSX.Element {
  const { options, failed } = useWarehouseOptions();
  const items: SelectOption[] =
    options === null
      ? statusOption(failed)
      : [
          { value: '', label: 'Choose a warehouse' },
          ...options.map((w) => ({
            value: w.id,
            label: `${w.code} ${w.name}${w.isDefault ? ' (default)' : ''}`,
          })),
        ];
  return (
    <Select
      name={name}
      aria-label="Warehouse"
      value={options === null ? '' : (value ?? '')}
      disabled={disabled || options === null}
      options={items}
      onChange={(event) => onChange(event.target.value || null)}
    />
  );
}

export function LocationPicker({
  name,
  warehouseId,
  value,
  onChange,
  label = 'Location',
  kinds,
  disabled,
}: LocationPickerProps): JSX.Element {
  const { options, failed } = useWarehouseOptions();
  const allowed = kinds ?? ['storage'];
  const warehouse = options?.find((w) => w.id === warehouseId);
  const items: SelectOption[] =
    options === null
      ? statusOption(failed)
      : [
          { value: '', label: 'Choose a location' },
          ...(warehouse?.locations ?? [])
            .filter((l) => allowed.includes(l.kind))
            .map((l) => ({ value: l.id, label: `${l.code} ${l.name}` })),
        ];
  return (
    <Select
      name={name}
      aria-label={label}
      value={options === null ? '' : (value ?? '')}
      disabled={disabled || options === null || warehouseId === null}
      options={items}
      onChange={(event) => onChange(event.target.value || null)}
    />
  );
}
