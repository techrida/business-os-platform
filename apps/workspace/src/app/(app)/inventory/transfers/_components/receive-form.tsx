'use client';

import { useActionState, useState } from 'react';

import type { StockTransferView } from '@bos/contracts';
import { LocationPicker } from '@/components/supply/warehouse-picker';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { receiveStockTransferAction } from '../actions';
import type { ActionState } from '../../../procurement/orders/_lib/state';
import { quantityText, receiveDefaults } from '../_lib/model';

export function ReceiveForm({
  view,
  today,
  idempotencyKey,
}: {
  view: StockTransferView;
  today: string;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    receiveStockTransferAction,
    { key: idempotencyKey },
  );
  const [receivedOn, setReceivedOn] = useState(today);
  const [locations, setLocations] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      receiveDefaults(view).map(({ lineId, toLocationId }) => [lineId, toLocationId ?? '']),
    ),
  );

  return (
    <form action={formAction} noValidate>
      <input type="hidden" name="id" value={view.id} />
      <input type="hidden" name="expectedVersion" value={view.version} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <Field label="Date received" error={state.errors?.receivedOn}>
        {(control) => (
          <DatePicker
            {...control}
            name="receivedOn"
            value={receivedOn}
            onChange={setReceivedOn}
            required
          />
        )}
      </Field>
      <div style={{ display: 'grid', gap: 12 }}>
        {view.lines.map((line) => (
          <fieldset
            key={line.id}
            style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: 16 }}
          >
            <legend>
              {line.itemCode} {line.itemName} · {quantityText(line.quantity)} {line.unitCode}
            </legend>
            <LocationPicker
              name={`to.${line.id}`}
              warehouseId={view.toWarehouseId}
              kinds={['storage', 'quarantine']}
              value={locations[line.id] || null}
              label="To location"
              onChange={(toLocationId) =>
                setLocations((current) => ({ ...current, [line.id]: toLocationId ?? '' }))
              }
            />
            {state.errors?.[`${line.id}.to`] ? (
              <p role="alert">{state.errors[`${line.id}.to`]}</p>
            ) : null}
          </fieldset>
        ))}
      </div>
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      <div
        style={{
          position: 'sticky',
          bottom: 0,
          padding: '12px 0',
          background: 'var(--surface-default)',
        }}
      >
        <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
          {pending ? 'Receiving…' : 'Receive'}
        </Button>
      </div>
    </form>
  );
}
