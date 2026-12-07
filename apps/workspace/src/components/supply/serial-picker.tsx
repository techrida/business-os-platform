'use client';

import { useEffect, useState } from 'react';

import { Checkbox } from '@/components/ui/checkbox';

export interface SerialPickerProps {
  name: string;
  itemId: string;
  locationId: string | null;
  count: number;
  value: readonly string[];
  onChange: (serialNos: string[]) => void;
  disabled?: boolean;
}

interface SerialOption {
  id: string;
  serialNo: string;
}

const SHOWN = 200;

/** Ticks up to `count` in-stock units of an item at a location; one hidden input per chosen number posts them. */
export function SerialPicker(props: SerialPickerProps) {
  return <SerialPickerForPlace key={JSON.stringify([props.itemId, props.locationId])} {...props} />;
}

function SerialPickerForPlace({
  name,
  itemId,
  locationId,
  count,
  value,
  onChange,
  disabled,
}: SerialPickerProps) {
  const [options, setOptions] = useState<SerialOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const location = locationId ? `&locationId=${encodeURIComponent(locationId)}` : '';
    fetch(`/inventory/serial-search?itemId=${encodeURIComponent(itemId)}${location}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`serial search failed with ${res.status}`);
        const body = (await res.json()) as { serials: SerialOption[] };
        if (controller.signal.aborted) return;
        setOptions(body.serials);
        setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailed(true);
        setLoading(false);
      });
    return () => controller.abort();
  }, [itemId, locationId]);

  const needle = filter.trim().toLowerCase();
  const shown = options
    .filter((o) => needle === '' || o.serialNo.toLowerCase().includes(needle))
    .slice(0, SHOWN);
  const full = value.length >= count;

  return (
    <div>
      <input
        type="search"
        aria-label="Find a serial number"
        placeholder="Type to filter"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        disabled={disabled}
      />
      {loading ? <p>Loading serial numbers…</p> : null}
      {failed ? <p role="alert">Serial numbers could not be loaded.</p> : null}
      {!loading && !failed && options.length === 0 ? <p>No serial numbers in stock here.</p> : null}
      {shown.length > 0 ? (
        <fieldset>
          <legend>Serial numbers</legend>
          {shown.map((option) => {
            const chosen = value.includes(option.serialNo);
            return (
              <label key={option.id}>
                <Checkbox
                  checked={chosen}
                  disabled={disabled}
                  disabledReason={!chosen && full ? `You have chosen ${count}.` : undefined}
                  onCheckedChange={(next) =>
                    onChange(
                      next
                        ? [...value, option.serialNo]
                        : value.filter((serialNo) => serialNo !== option.serialNo),
                    )
                  }
                />{' '}
                {option.serialNo}
              </label>
            );
          })}
        </fieldset>
      ) : null}
      {value.map((serialNo) => (
        <input key={serialNo} type="hidden" name={name} value={serialNo} />
      ))}
      <p aria-live="polite">
        {value.length} of {count} chosen
      </p>
    </div>
  );
}
