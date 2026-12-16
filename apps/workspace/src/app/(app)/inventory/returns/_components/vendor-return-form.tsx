'use client';

import type { VendorReturnSource } from '@bos/contracts';
import { Dec } from '@bos/locale';
import { useActionState, useState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input, Textarea } from '@/components/ui/field';
import { QuantityInput } from '@/components/ui/number-input';
import { Select } from '@/components/ui/select';
import { Table, Td, Th } from '@/components/ui/table';

import { quantityText } from '../../adjustments/_lib/model';
import { createVendorReturnAction } from '../vendor-actions';
import type { ReturnActionState } from '../actions';
import styles from '../returns.module.css';

export interface VendorReturnFormProps {
  source: VendorReturnSource;
  idempotencyKey: string;
  cancelHref: string;
}

const placeValue = (place: {
  locationId: string;
  batchId: string | null;
}) => `${place.locationId}|${place.batchId ?? ''}`;

const placeLabel = (place: {
  locationCode: string;
  batchNo: string | null;
  available: string;
}) =>
  `${place.locationCode}${place.batchNo ? ` · ${place.batchNo}` : ''} (${quantityText(place.available)})`;

export function VendorReturnForm({
  source,
  idempotencyKey,
  cancelHref,
}: VendorReturnFormProps): JSX.Element {
  const [state, formAction, pending] = useActionState<ReturnActionState, FormData>(
    createVendorReturnAction,
    { key: idempotencyKey },
  );
  const [reason, setReason] = useState('');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [places, setPlaces] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const line of source.lines) {
      if (line.tracking === 'serial') continue;
      const first = line.places[0];
      if (first) initial[line.receiptLineId] = placeValue(first);
    }
    return initial;
  });
  const [serials, setSerials] = useState<Record<string, string[]>>({});
  const errors = state.fieldErrors ?? {};
  const fromCustomer = source.sourceReturnLineId !== null;

  function toggleSerial(lineId: string, serialId: string, checked: boolean) {
    setSerials((current) => {
      const chosen = current[lineId] ?? [];
      const next = checked
        ? chosen.includes(serialId)
          ? chosen
          : [...chosen, serialId]
        : chosen.filter((id) => id !== serialId);
      return { ...current, [lineId]: next };
    });
  }

  return (
    <form action={formAction} noValidate className={styles.form}>
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <input type="hidden" name="purchaseOrderId" value={source.purchaseOrderId} />
      <input type="hidden" name="warehouseId" value={source.warehouseId} />
      {source.sourceReturnLineId !== null ? (
        <input type="hidden" name="sourceReturnLineId" value={source.sourceReturnLineId} />
      ) : null}
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      <Field label="Receipt" error={errors['purchaseOrderId'] ?? errors['warehouseId']}>
        {(control) => (
          <Input
            {...control}
            name="receiptDisplay"
            readOnly
            value={`${source.receiptNumber} · ${source.purchaseOrderNumber} · ${source.vendorName}`}
          />
        )}
      </Field>
      <Field label="Reason" error={errors['reason']}>
        {(control) => (
          <Textarea
            {...control}
            name="reason"
            value={reason}
            maxLength={1000}
            onChange={(event) => setReason(event.target.value)}
            required
            disabled={pending}
          />
        )}
      </Field>
      {errors['lines'] ? (
        <p role="alert" className={styles.fieldError}>
          {errors['lines']}
        </p>
      ) : null}
      <Table caption="Lines to return" minWidth={720}>
        <thead>
          <tr>
            <Th>Item</Th>
            <Th>Received</Th>
            <Th>In stock</Th>
            <Th>Quantity</Th>
            <Th>Serials</Th>
          </tr>
        </thead>
        <tbody>
          {source.lines.map((line) => {
            const inStock = line.places.reduce(
              (sum, place) => sum.plus(new Dec(place.available)),
              new Dec(0),
            );
            const nothingLeft =
              new Dec(line.returnable).lessThanOrEqualTo(0) || line.places.length === 0;
            const lineError = errors[`lines.${line.receiptLineId}`];
            const chosenPlaceValue = places[line.receiptLineId] ?? '';
            const chosenPlace =
              line.places.find((place) => placeValue(place) === chosenPlaceValue) ?? line.places[0];
            const maxQuantity =
              chosenPlace === undefined
                ? '0'
                : quantityText(
                    Dec.min(new Dec(line.returnable), new Dec(chosenPlace.available)).toFixed(4),
                  );
            const ticked = serials[line.receiptLineId] ?? [];
            return (
              <tr key={line.receiptLineId} className={styles.lineRow}>
                <Td>
                  <strong>{line.itemCode}</strong> {line.itemName}
                </Td>
                <Td>
                  {quantityText(line.receivedQuantity)} {line.unitCode}
                  {new Dec(line.onOpenReturns).greaterThan(0) ? (
                    <span
                      style={{ display: 'block', color: 'var(--text-muted, #667085)' }}
                    >
                      {quantityText(line.onOpenReturns)} on other returns
                    </span>
                  ) : null}
                </Td>
                <Td>{quantityText(inStock.toFixed(4))}</Td>
                <Td>
                  {nothingLeft ? (
                    'Nothing left to return'
                  ) : line.tracking === 'serial' ? (
                    fromCustomer ? (
                      <>
                        {quantityText(String(line.serials.length))}
                        {line.serials.map((serial) => (
                          <span key={serial.id}>
                            <input
                              type="hidden"
                              name={`lines.${line.receiptLineId}.serialIds`}
                              value={serial.id}
                            />
                            <input
                              type="hidden"
                              name={`lines.${line.receiptLineId}.serialLocation.${serial.id}`}
                              value={serial.locationId}
                            />
                          </span>
                        ))}
                      </>
                    ) : null
                  ) : fromCustomer ? (
                    <>
                      {quantityText(chosenPlace?.available ?? '0')}
                      {chosenPlace ? (
                        <input
                          type="hidden"
                          name={`lines.${line.receiptLineId}.place`}
                          value={placeValue(chosenPlace)}
                        />
                      ) : null}
                      <input
                        type="hidden"
                        name={`lines.${line.receiptLineId}.quantity`}
                        value={quantityText(chosenPlace?.available ?? '0')}
                      />
                    </>
                  ) : (
                    <>
                      <Select
                        name={`lines.${line.receiptLineId}.place`}
                        aria-label="From"
                        value={chosenPlace === undefined ? '' : placeValue(chosenPlace)}
                        onChange={(event) =>
                          setPlaces((current) => ({
                            ...current,
                            [line.receiptLineId]: event.target.value,
                          }))
                        }
                        disabled={pending}
                        options={line.places.map((place) => ({
                          value: placeValue(place),
                          label: placeLabel(place),
                        }))}
                      />
                      <QuantityInput
                        name={`lines.${line.receiptLineId}.quantity`}
                        aria-label="Quantity"
                        max={maxQuantity}
                        value={quantities[line.receiptLineId] ?? ''}
                        onValueChange={(value) =>
                          setQuantities((current) => ({
                            ...current,
                            [line.receiptLineId]: value,
                          }))
                        }
                        disabled={pending}
                      />
                    </>
                  )}
                  {lineError ? (
                    <p role="alert" className={styles.fieldError}>
                      {lineError}
                    </p>
                  ) : null}
                </Td>
                <Td>
                  {nothingLeft ? null : line.tracking === 'serial' ? (
                    fromCustomer ? (
                      <span>{line.serials.map((serial) => serial.serialNo).join(', ')}</span>
                    ) : (
                      <div className={styles.serialList}>
                        {line.serials.map((serial) => {
                          const checked = ticked.includes(serial.id);
                          return (
                            <label key={serial.id} className={styles.serialCheck}>
                              <Checkbox
                                name={`lines.${line.receiptLineId}.serialIds`}
                                value={serial.id}
                                checked={checked}
                                onCheckedChange={(next) =>
                                  toggleSerial(line.receiptLineId, serial.id, next)
                                }
                                disabled={pending}
                              />
                              <input
                                type="hidden"
                                name={`lines.${line.receiptLineId}.serialLocation.${serial.id}`}
                                value={serial.locationId}
                              />
                              <span>{serial.serialNo}</span>
                            </label>
                          );
                        })}
                      </div>
                    )
                  ) : null}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <div className={styles.actions}>
        <Button type="submit" variant="secondary" disabled={pending} aria-busy={pending || undefined}>
          {pending ? 'Saving…' : 'Save draft'}
        </Button>
        <LinkButton href={cancelHref} variant="secondary">
          Cancel
        </LinkButton>
      </div>
    </form>
  );
}
