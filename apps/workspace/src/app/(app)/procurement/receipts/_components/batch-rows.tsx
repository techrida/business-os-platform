'use client';

import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input } from '@/components/ui/field';
import { QuantityInput } from '@/components/ui/number-input';

import { MAX_BATCHES, type BatchValues } from '../_lib/forms';
import styles from './batch-rows.module.css';

const blank = (): BatchValues => ({ batchNo: '', quantity: '', expiryOn: '' });

export function BatchRows({
  poLineId,
  lineNo,
  rows,
  onChange,
  error,
  disabled,
}: {
  poLineId: string;
  lineNo: number;
  rows: readonly BatchValues[];
  onChange: (rows: BatchValues[]) => void;
  error?: string;
  disabled?: boolean;
}): React.JSX.Element {
  const shown = rows.length === 0 ? [blank()] : rows;
  const label = (text: string, index: number) => (
    <>
      {text}
      <span className="sr-only">
        {' '}
        (batch {index + 1}, line {lineNo})
      </span>
    </>
  );

  return (
    <fieldset className={styles.batchRows}>
      <legend>
        Batches<span className="sr-only"> (line {lineNo})</span>
      </legend>
      {shown.map((row, index) => (
        <div className={styles.batchRow} key={index}>
          <Field label={label('Batch number', index)}>
            {(control) => (
              <Input
                {...control}
                name={`batchNo:${poLineId}:${index}`}
                value={row.batchNo}
                maxLength={100}
                autoComplete="off"
                disabled={disabled}
                onChange={(event) => {
                  const next = [...shown];
                  next[index] = { ...row, batchNo: event.target.value };
                  onChange(next);
                }}
              />
            )}
          </Field>
          <Field label={label('Quantity', index)}>
            {(control) => (
              <QuantityInput
                {...control}
                name={`batchQty:${poLineId}:${index}`}
                value={row.quantity}
                disabled={disabled}
                onValueChange={(quantity) => {
                  const next = [...shown];
                  next[index] = { ...row, quantity };
                  onChange(next);
                }}
              />
            )}
          </Field>
          <Field label={label('Expiry', index)}>
            {(control) => (
              <DatePicker
                {...control}
                name={`batchExpiry:${poLineId}:${index}`}
                value={row.expiryOn}
                disabled={disabled}
                onChange={(expiryOn) => {
                  const next = [...shown];
                  next[index] = { ...row, expiryOn };
                  onChange(next);
                }}
                validation="aria"
              />
            )}
          </Field>
          {shown.length > 1 ? (
            <Button
              variant="ghost"
              size="small"
              aria-label={`Remove batch ${index + 1}`}
              disabled={disabled}
              onClick={() => onChange(shown.filter((_, rowIndex) => rowIndex !== index))}
            >
              Remove
            </Button>
          ) : null}
        </div>
      ))}
      <Button
        variant="secondary"
        disabled={disabled || shown.length >= MAX_BATCHES}
        onClick={() => onChange([...shown, blank()])}
      >
        Add batch
      </Button>
      <input type="hidden" name={`batchCount:${poLineId}`} value={shown.length} />
      {error ? (
        <p role="alert" className={styles.fieldError}>
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
