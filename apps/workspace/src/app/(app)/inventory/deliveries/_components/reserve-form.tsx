'use client';

import { useActionState, useState } from 'react';

import type { DeliveryOrderView } from '@bos/contracts';
import { LocationPicker } from '@/components/supply/warehouse-picker';
import { SerialPicker } from '@/components/supply/serial-picker';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';

import type { ActionState } from '../../../procurement/orders/_lib/state';
import { reserveDeliveryOrderAction } from '../actions';
import { quantityText, serialCount } from '../_lib/model';

export function ReserveForm({
  view,
  batches,
  idempotencyKey,
}: {
  view: DeliveryOrderView;
  batches: Readonly<Record<string, readonly { id: string; batchNo: string }[]>>;
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    reserveDeliveryOrderAction,
    {
      key: idempotencyKey,
    },
  );
  const [locations, setLocations] = useState<Record<string, string>>({});
  const [batchesByLine, setBatchesByLine] = useState<Record<string, string>>({});
  const [serials, setSerials] = useState<Record<string, string[]>>({});
  const errors = state.errors ?? {};

  return (
    <form action={action} noValidate>
      <input type="hidden" name="id" value={view.id} />
      <input type="hidden" name="expectedVersion" value={view.version} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      {view.lines.map((line) => {
        const choices = batches[line.itemId] ?? [];
        return (
          <fieldset key={line.id}>
            <legend>
              {line.itemCode} {line.itemName} · {quantityText(line.quantity)} {line.unitCode}
            </legend>
            <Field label="Location" error={errors[`${line.id}.location`]}>
              {() => (
                <LocationPicker
                  name={`location.${line.id}`}
                  warehouseId={view.warehouseId}
                  kinds={['storage']}
                  value={locations[line.id] ?? null}
                  onChange={(id) => {
                    const next = id ?? '';
                    if (next === (locations[line.id] ?? '')) return;
                    setLocations((current) => ({ ...current, [line.id]: next }));
                    setSerials((current) =>
                      (current[line.id]?.length ?? 0) > 0 ? { ...current, [line.id]: [] } : current,
                    );
                    setBatchesByLine((current) =>
                      current[line.id] ? { ...current, [line.id]: '' } : current,
                    );
                  }}
                />
              )}
            </Field>
            {line.tracking === 'batch' ? (
              <Field label="Batch" error={errors[`${line.id}.batch`]}>
                {(control) => (
                  <Select
                    {...control}
                    name={`batch.${line.id}`}
                    required={choices.length > 0}
                    value={batchesByLine[line.id] ?? ''}
                    onChange={(event) =>
                      setBatchesByLine((current) => ({
                        ...current,
                        [line.id]: event.target.value,
                      }))
                    }
                    options={
                      choices.length === 0
                        ? [{ value: '', label: 'No batch in stock', disabled: true }]
                        : [
                            { value: '', label: 'Choose a batch' },
                            ...choices.map((batch) => ({ value: batch.id, label: batch.batchNo })),
                          ]
                    }
                  />
                )}
              </Field>
            ) : null}
            {line.tracking === 'serial' ? (
              <Field label="Serial numbers" error={errors[`${line.id}.serials`]}>
                {() => (
                  <SerialPicker
                    name={`serials.${line.id}`}
                    itemId={line.itemId}
                    locationId={locations[line.id] || null}
                    count={serialCount(line.quantity)}
                    value={serials[line.id] ?? []}
                    onChange={(value) =>
                      setSerials((current) => ({ ...current, [line.id]: value }))
                    }
                  />
                )}
              </Field>
            ) : null}
          </fieldset>
        );
      })}
      <Button type="submit" aria-busy={pending || undefined}>
        {pending ? 'Reserving…' : 'Reserve'}
      </Button>
    </form>
  );
}
