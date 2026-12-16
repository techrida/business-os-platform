'use client';

import { useActionState, useRef, useState } from 'react';

import { ItemPicker, type ItemPickerOption } from '@/components/supply/item-picker';
import { LocationPicker } from '@/components/supply/warehouse-picker';
import { SerialPicker } from '@/components/supply/serial-picker';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Textarea } from '@/components/ui/field';
import { QuantityInput } from '@/components/ui/number-input';
import { Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';

import type { ActionState } from '../../../procurement/orders/_lib/state';
import { createStockTransferAction } from '../actions';
import { TRANSFERS_PATH, serialCount } from '../_lib/model';

interface DraftLine {
  key: string;
  item: ItemPickerOption | null;
  fromLocationId: string;
  toLocationId: string;
  quantity: string;
  batchNo: string;
  serialNos: string[];
}

function emptyLine(key: string): DraftLine {
  return {
    key,
    item: null,
    fromLocationId: '',
    toLocationId: '',
    quantity: '',
    batchNo: '',
    serialNos: [],
  };
}

export function TransferForm({
  warehouses,
  today,
  idempotencyKey,
}: {
  warehouses: readonly { id: string; code: string; name: string; isDefault: boolean }[];
  today: string;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    createStockTransferAction,
    { key: idempotencyKey },
  );
  const defaultWarehouse =
    warehouses.find((warehouse) => warehouse.isDefault)?.id ?? warehouses[0]?.id ?? '';
  const [fromWarehouseId, setFromWarehouseId] = useState(defaultWarehouse);
  const [toWarehouseId, setToWarehouseId] = useState(defaultWarehouse);
  const [dispatchedOn, setDispatchedOn] = useState(today);
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([emptyLine('line-1')]);
  const nextLine = useRef(2);
  const errors = state.errors ?? {};
  const sameWarehouse = fromWarehouseId === toWarehouseId;

  function updateLine(key: string, change: Partial<DraftLine>) {
    setLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...change } : line)),
    );
  }

  function setFromWarehouse(id: string) {
    setFromWarehouseId(id);
    setLines((current) => current.map((line) => ({ ...line, fromLocationId: '', serialNos: [] })));
  }

  function setToWarehouse(id: string) {
    setToWarehouseId(id);
    setLines((current) => current.map((line) => ({ ...line, toLocationId: '' })));
  }

  return (
    <form action={formAction} noValidate>
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <input type="hidden" name="rowKeys" value={lines.map((line) => line.key).join(',')} />
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      {errors.form ? <p role="alert">{errors.form}</p> : null}
      <Panel title="Transfer details">
        <Field label="From warehouse" error={errors.fromWarehouseId}>
          {(control) => (
            <Select
              {...control}
              name="fromWarehouseId"
              required
              value={fromWarehouseId}
              onChange={(event) => setFromWarehouse(event.target.value)}
              options={[
                { value: '', label: 'Choose a warehouse' },
                ...warehouses.map((warehouse) => ({
                  value: warehouse.id,
                  label: `${warehouse.code} ${warehouse.name}`,
                })),
              ]}
            />
          )}
        </Field>
        <Field label="To warehouse" error={errors.toWarehouseId}>
          {(control) => (
            <Select
              {...control}
              name="toWarehouseId"
              required
              value={toWarehouseId}
              onChange={(event) => setToWarehouse(event.target.value)}
              options={[
                { value: '', label: 'Choose a warehouse' },
                ...warehouses.map((warehouse) => ({
                  value: warehouse.id,
                  label: `${warehouse.code} ${warehouse.name}`,
                })),
              ]}
            />
          )}
        </Field>
        <Field label="Date" error={errors.dispatchedOn}>
          {(control) => (
            <DatePicker
              {...control}
              name="dispatchedOn"
              value={dispatchedOn}
              onChange={setDispatchedOn}
              required
            />
          )}
        </Field>
        <Field label="Note" optional error={errors.note}>
          {(control) => (
            <Textarea
              {...control}
              name="note"
              value={note}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
            />
          )}
        </Field>
      </Panel>
      <Panel title="Lines">
        <div style={{ display: 'grid', gap: 16 }}>
          {lines.map((line, index) => (
            <fieldset
              key={line.key}
              style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: 16 }}
            >
              <legend>Line {index + 1}</legend>
              <input
                type="hidden"
                name={`tracking.${line.key}`}
                value={line.item?.tracking ?? ''}
              />
              <div
                style={{
                  display: 'grid',
                  gap: 12,
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))',
                  alignItems: 'start',
                }}
              >
                <div>
                  <ItemPicker
                    name={`item.${line.key}`}
                    value={line.item?.id ?? null}
                    only="stock"
                    label="Item"
                    onChange={(_id, item) =>
                      updateLine(line.key, { item, serialNos: [], batchNo: '' })
                    }
                  />
                  {errors[`${line.key}.item`] ? (
                    <p role="alert">{errors[`${line.key}.item`]}</p>
                  ) : null}
                </div>
                <div>
                  <LocationPicker
                    name={`from.${line.key}`}
                    warehouseId={fromWarehouseId || null}
                    kinds={sameWarehouse ? ['storage', 'quarantine'] : ['storage']}
                    value={line.fromLocationId || null}
                    label="From location"
                    onChange={(fromLocationId) =>
                      updateLine(line.key, { fromLocationId: fromLocationId ?? '', serialNos: [] })
                    }
                  />
                  {errors[`${line.key}.from`] ? (
                    <p role="alert">{errors[`${line.key}.from`]}</p>
                  ) : null}
                </div>
                <div>
                  <LocationPicker
                    name={`to.${line.key}`}
                    warehouseId={toWarehouseId || null}
                    kinds={['storage', 'quarantine']}
                    value={line.toLocationId || null}
                    label="To location"
                    onChange={(toLocationId) =>
                      updateLine(line.key, { toLocationId: toLocationId ?? '' })
                    }
                  />
                  {!sameWarehouse ? <p>Choose now or when it arrives.</p> : null}
                  {errors[`${line.key}.to`] ? <p role="alert">{errors[`${line.key}.to`]}</p> : null}
                </div>
                {line.item?.tracking === 'batch' ? (
                  <Field label="Batch" error={errors[`${line.key}.batch`]}>
                    {(control) => (
                      <Input
                        {...control}
                        name={`batchNo.${line.key}`}
                        value={line.batchNo}
                        onChange={(event) => updateLine(line.key, { batchNo: event.target.value })}
                      />
                    )}
                  </Field>
                ) : null}
                {line.item?.tracking === 'serial' ? (
                  <fieldset style={{ border: 0, padding: 0 }}>
                    <legend>Serials</legend>
                    <SerialPicker
                      name={`serials.${line.key}`}
                      itemId={line.item.id}
                      locationId={line.fromLocationId || null}
                      count={serialCount(line.quantity)}
                      value={line.serialNos}
                      onChange={(serialNos) => updateLine(line.key, { serialNos })}
                    />
                    {errors[`${line.key}.serials`] ? (
                      <p role="alert">{errors[`${line.key}.serials`]}</p>
                    ) : null}
                  </fieldset>
                ) : null}
                <Field label="Quantity" error={errors[`${line.key}.qty`]}>
                  {(control) => (
                    <QuantityInput
                      {...control}
                      name={`qty.${line.key}`}
                      value={line.quantity}
                      onValueChange={(quantity) => updateLine(line.key, { quantity })}
                    />
                  )}
                </Field>
              </div>
              {lines.length > 1 ? (
                <div style={{ marginTop: 12 }}>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      setLines((current) => current.filter((item) => item.key !== line.key))
                    }
                  >
                    Remove
                  </Button>
                </div>
              ) : null}
            </fieldset>
          ))}
          <Button
            type="button"
            variant="secondary"
            disabled={lines.length >= 50}
            onClick={() => {
              const key = `line-${nextLine.current}`;
              nextLine.current += 1;
              setLines((current) => [...current, emptyLine(key)]);
            }}
          >
            Add line
          </Button>
        </div>
      </Panel>
      <div
        style={{
          position: 'sticky',
          bottom: 0,
          zIndex: 1,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          padding: '12px 0',
          background: 'var(--surface-default)',
        }}
      >
        <Button
          type="submit"
          name="intent"
          value="dispatch"
          disabled={pending}
          aria-busy={pending || undefined}
        >
          {pending ? 'Dispatching…' : 'Dispatch'}
        </Button>
        <Button type="submit" name="intent" value="draft" variant="secondary" disabled={pending}>
          Save draft
        </Button>
        <LinkButton variant="ghost" href={TRANSFERS_PATH}>
          Cancel
        </LinkButton>
      </div>
    </form>
  );
}
