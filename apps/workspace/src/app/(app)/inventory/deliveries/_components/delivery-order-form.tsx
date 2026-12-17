'use client';

import type { CountryCode, DeliveryPlanLine, DeliveryPlanView } from '@bos/contracts';
import { Dec } from '@bos/locale';
import { useActionState, useRef, useState } from 'react';

import { useFocusOnProblem } from '@/components/p2/quotations/action-dialog';
import { ItemPicker, type ItemPickerOption } from '@/components/supply/item-picker';
import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { CountrySelect } from '@/components/ui/country-select';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input } from '@/components/ui/field';
import { QuantityInput } from '@/components/ui/number-input';
import { Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';
import { Table, Td, Th } from '@/components/ui/table';

import type { ActionState } from '../../../procurement/orders/_lib/state';
import { createDeliveryOrderAction } from '../actions';
import { quantityText } from '../_lib/model';

export function DeliveryOrderForm({
  plan,
  lines,
  warehouses,
  idempotencyKey,
}: {
  plan: DeliveryPlanView;
  lines: readonly DeliveryPlanLine[];
  warehouses: readonly { id: string; code: string; name: string; isDefault: boolean }[];
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    createDeliveryOrderAction,
    { key: idempotencyKey },
  );
  const defaultWarehouse =
    warehouses.find((warehouse) => warehouse.isDefault)?.id ?? warehouses[0]?.id ?? '';
  const [warehouseId, setWarehouseId] = useState(defaultWarehouse);
  const [plannedOn, setPlannedOn] = useState('');
  const [shipLine, setShipLine] = useState(plan.shipTo.line);
  const [shipCity, setShipCity] = useState(plan.shipTo.city);
  const [country, setCountry] = useState<CountryCode>(plan.shipTo.country);
  const [itemIds, setItemIds] = useState<Record<string, string>>({});
  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      lines.map((line) => [line.salesOrderLineId, quantityText(line.remainingQuantity)]),
    ),
  );
  const wrapRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  useFocusOnProblem(state, wrapRef, summaryRef);
  const errors = state.errors ?? {};

  return (
    <div ref={wrapRef}>
      <form action={formAction} noValidate>
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <input type="hidden" name="salesOrderId" value={plan.salesOrderId} />
        {state.error ? (
          <Alert ref={summaryRef} tabIndex={-1} tone="error" role="alert">
            {state.error}
          </Alert>
        ) : null}
        {errors.form ? <p role="alert">{errors.form}</p> : null}
        <Panel title="Delivery details">
          <Field label="Sales order">
            {(control) => (
              <Input
                {...control}
                value={`${plan.salesOrderNumber ?? 'Draft'} · ${plan.customerName}`}
                readOnly
              />
            )}
          </Field>
          <Field label="Warehouse" error={errors.warehouseId}>
            {(control) => (
              <Select
                {...control}
                name="warehouseId"
                required
                value={warehouseId}
                onChange={(event) => setWarehouseId(event.target.value)}
                options={[
                  { value: '', label: 'Choose a warehouse' },
                  ...warehouses.map((warehouse) => ({
                    value: warehouse.id,
                    label: `${warehouse.code} ${warehouse.name}${warehouse.isDefault ? ' (default)' : ''}`,
                  })),
                ]}
              />
            )}
          </Field>
          <Field label="Planned date" optional error={errors.plannedOn}>
            {(control) => (
              <DatePicker {...control} name="plannedOn" value={plannedOn} onChange={setPlannedOn} />
            )}
          </Field>
          <Field label="Street address" error={errors.shipLine}>
            {(control) => (
              <Input
                {...control}
                name="shipLine"
                value={shipLine}
                onChange={(event) => setShipLine(event.target.value)}
              />
            )}
          </Field>
          <Field label="City" error={errors.shipCity}>
            {(control) => (
              <Input
                {...control}
                name="shipCity"
                value={shipCity}
                onChange={(event) => setShipCity(event.target.value)}
              />
            )}
          </Field>
          <Field label="Country" error={errors.shipCountry}>
            {(control) => (
              <CountrySelect
                {...control}
                value={country}
                onChange={setCountry}
                name="shipCountry"
              />
            )}
          </Field>
        </Panel>
        <Panel title="Lines to deliver">
          <Table caption="Lines to deliver" minWidth={720}>
            <thead>
              <tr>
                <Th>Item</Th>
                <Th>Ordered</Th>
                <Th>Already planned</Th>
                <Th align="end">Quantity</Th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const selected = itemIds[line.salesOrderLineId] ?? line.catalogItemId ?? '';
                return (
                  <tr key={line.salesOrderLineId}>
                    <Th scope="row">
                      {line.description}
                      <small>Line {line.lineNo}</small>
                      {line.catalogItemId ? (
                        <input
                          type="hidden"
                          name={`item.${line.salesOrderLineId}`}
                          value={line.catalogItemId}
                        />
                      ) : (
                        <ItemPicker
                          name={`item.${line.salesOrderLineId}`}
                          value={selected || null}
                          only="stock"
                          label="Item"
                          onChange={(id: string | null, _item: ItemPickerOption | null) =>
                            setItemIds((current) => ({
                              ...current,
                              [line.salesOrderLineId]: id ?? '',
                            }))
                          }
                        />
                      )}
                      {errors[`item.${line.salesOrderLineId}`] ? (
                        <p role="alert">{errors[`item.${line.salesOrderLineId}`]}</p>
                      ) : null}
                    </Th>
                    <Td>
                      {quantityText(line.orderedQuantity)} {line.uom}
                    </Td>
                    <Td>
                      {quantityText(
                        new Dec(line.plannedQuantity).plus(line.dispatchedQuantity).toString(),
                      )}
                    </Td>
                    <Td align="end">
                      <Field
                        label={`Quantity for line ${line.lineNo}`}
                        error={errors[`qty.${line.salesOrderLineId}`]}
                      >
                        {(control) => (
                          <QuantityInput
                            {...control}
                            name={`qty.${line.salesOrderLineId}`}
                            value={quantities[line.salesOrderLineId] ?? ''}
                            onValueChange={(next) =>
                              setQuantities((current) => ({
                                ...current,
                                [line.salesOrderLineId]: next,
                              }))
                            }
                            aria-label={`Quantity for line ${line.lineNo}`}
                            uom={line.uom}
                          />
                        )}
                      </Field>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Panel>
        <div>
          <Button type="submit" aria-busy={pending || undefined}>
            {pending ? 'Creating…' : 'Create delivery order'}
          </Button>{' '}
          <LinkButton variant="secondary" href={`/sales-orders/${plan.salesOrderId}`}>
            Cancel
          </LinkButton>
        </div>
      </form>
    </div>
  );
}
