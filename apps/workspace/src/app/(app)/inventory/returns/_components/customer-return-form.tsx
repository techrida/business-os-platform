'use client';

import type { DeliveryOrderView } from '@bos/contracts';
import { Dec } from '@bos/locale';
import { useActionState, useState, type JSX } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input, Textarea } from '@/components/ui/field';
import { QuantityInput } from '@/components/ui/number-input';
import { Table, Td, Th } from '@/components/ui/table';

import { quantityText } from '../../adjustments/_lib/model';
import { createCustomerReturnAction, type ReturnActionState } from '../actions';
import styles from '../returns.module.css';

export interface CustomerReturnFormProps {
  order: Pick<DeliveryOrderView, 'id' | 'number' | 'customerName' | 'lines'>;
  returned: Readonly<Record<string, { quantity: string; serialIds: readonly string[] }>>;
  idempotencyKey: string;
}

export function CustomerReturnForm({
  order,
  returned,
  idempotencyKey,
}: CustomerReturnFormProps): JSX.Element {
  const [state, formAction, pending] = useActionState<ReturnActionState, FormData>(
    createCustomerReturnAction,
    { key: idempotencyKey },
  );
  const [reason, setReason] = useState('');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [serials, setSerials] = useState<Record<string, string[]>>({});
  const errors = state.fieldErrors ?? {};
  const deliveryHref = `/inventory/deliveries/${order.id}`;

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
      <input type="hidden" name="deliveryOrderId" value={order.id} />
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      <Field label="Delivery order" error={errors['deliveryOrderId']}>
        {(control) => (
          <Input
            {...control}
            name="deliveryOrderDisplay"
            readOnly
            value={`${order.number ?? 'Draft'} · ${order.customerName}`}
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
            <Th>Delivered</Th>
            <Th>Already returned</Th>
            <Th>Quantity</Th>
            <Th>Serials</Th>
          </tr>
        </thead>
        <tbody>
          {order.lines.map((line) => {
            const prior = returned[line.id];
            const already = new Dec(prior?.quantity ?? '0');
            const available = Dec.max(0, new Dec(line.quantity).minus(already)).toFixed(4);
            const availableText = quantityText(available);
            const nothingLeft = new Dec(availableText).lessThanOrEqualTo(0);
            const priorSerials = new Set(prior?.serialIds ?? []);
            const selectable =
              line.tracking === 'serial'
                ? line.serials.filter((serial) => !priorSerials.has(serial.id))
                : [];
            const serialLeft = line.tracking === 'serial' && selectable.length > 0;
            const lineError = errors[`lines.${line.id}`];
            return (
              <tr key={line.id} className={styles.lineRow}>
                <Td>
                  <strong>{line.itemCode}</strong> {line.itemName}
                </Td>
                <Td>
                  {quantityText(line.quantity)} {line.unitCode}
                </Td>
                <Td>
                  {already.greaterThan(0)
                    ? `${quantityText(already.toFixed(4))} ${line.unitCode}`
                    : '0'}
                </Td>
                <Td>
                  {nothingLeft || (line.tracking === 'serial' && !serialLeft) ? (
                    'Nothing left to return'
                  ) : line.tracking === 'serial' ? (
                    <input type="hidden" name={`lines.${line.id}.quantity`} value="" />
                  ) : (
                    <QuantityInput
                      name={`lines.${line.id}.quantity`}
                      aria-label="Quantity"
                      max={availableText}
                      value={quantities[line.id] ?? ''}
                      onValueChange={(value) =>
                        setQuantities((current) => ({ ...current, [line.id]: value }))
                      }
                      disabled={pending}
                    />
                  )}
                  {lineError ? (
                    <p role="alert" className={styles.fieldError}>
                      {lineError}
                    </p>
                  ) : null}
                </Td>
                <Td>
                  {line.tracking === 'serial' && !nothingLeft && serialLeft ? (
                    <div className={styles.serialList}>
                      {selectable.map((serial) => {
                        const checked = (serials[line.id] ?? []).includes(serial.id);
                        return (
                          <label key={serial.id} className={styles.serialCheck}>
                            <Checkbox
                              name={`lines.${line.id}.serialIds`}
                              value={serial.id}
                              checked={checked}
                              onCheckedChange={(next) => toggleSerial(line.id, serial.id, next)}
                              disabled={pending}
                            />
                            <span>{serial.serialNo}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : null}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <div className={styles.actions}>
        <Button
          type="submit"
          name="intent"
          value="draft"
          variant="secondary"
          disabled={pending}
          aria-busy={pending || undefined}
        >
          {pending ? 'Saving…' : 'Save draft'}
        </Button>
        <Button
          type="submit"
          name="intent"
          value="authorise"
          disabled={pending}
          aria-busy={pending || undefined}
        >
          Authorise
        </Button>
        <LinkButton href={deliveryHref} variant="secondary">
          Cancel
        </LinkButton>
      </div>
    </form>
  );
}
