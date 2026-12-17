'use client';

import type { StockCountLineView } from '@bos/contracts';
import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { QuantityInput } from '@/components/ui/number-input';
import { Panel } from '@/components/ui/panel';
import { SerialEntry } from '@/components/supply/serial-entry';

import { saveCountLinesAction, type CountFormState } from '../actions';
import styles from '../counts.module.css';

type EditableLine = StockCountLineView & { countedQuantity: string | null; serialNos: string[] };

function quantityText(value: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  const trimmed = value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  return /^-0+$/.test(trimmed) ? '0' : trimmed;
}

export function CountSheet({
  countId,
  lines: initialLines,
  idempotencyKey,
}: {
  countId: string;
  lines: StockCountLineView[];
  idempotencyKey: string;
}) {
  const [lines, setLines] = useState<EditableLine[]>(() =>
    initialLines.map((line) => ({ ...line, serialNos: [...line.serialNos] })),
  );
  const [dirty, setDirty] = useState<Set<string>>(() => new Set());
  const [state, action, pending] = useActionState<CountFormState, FormData>(saveCountLinesAction, {
    key: idempotencyKey,
  });

  function changeLine(id: string, change: Partial<EditableLine>) {
    setLines((current) => current.map((line) => (line.id === id ? { ...line, ...change } : line)));
    setDirty((current) => new Set(current).add(id));
  }

  return (
    <Panel title="Count lines" description="Enter what you find at each place and save as you go.">
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      {state.saved ? <p role="status">Counts saved</p> : null}
      <form noValidate action={action}>
        <input type="hidden" name="countId" value={countId} />
        <input type="hidden" name="idempotencyKey" value={state.key} />
        <ul className={styles.lineList}>
          {lines.map((line, index) => {
            const changed = dirty.has(line.id);
            const serial = line.tracking === 'serial';
            const fieldName = `lines.${index}.countedQuantity`;
            const serialName = `lines.${index}.serialNos`;
            return (
              <li className={styles.lineCard} key={line.id}>
                <div>
                  <strong>
                    {line.itemCode} {line.itemName}
                  </strong>
                  <div className={styles.lineDetails}>
                    <span>Location {line.locationCode}</span>
                    {line.batchNo !== null ? <span>Batch {line.batchNo}</span> : null}
                  </div>
                </div>
                <input
                  type="hidden"
                  name={`lines.${index}.lineId`}
                  value={line.id}
                  disabled={!changed}
                />
                {serial ? (
                  <>
                    <input
                      type="hidden"
                      name={fieldName}
                      value={String(line.serialNos.length)}
                      disabled={!changed}
                    />
                    <SerialEntry
                      name={changed ? serialName : `unchanged.${index}`}
                      count={line.serialNos.length}
                      value={line.serialNos}
                      onChange={(serialNos) => changeLine(line.id, { serialNos })}
                    />
                    <p aria-live="polite">{line.serialNos.length} counted</p>
                  </>
                ) : (
                  <Field
                    label={
                      <>
                        Counted
                        <span className="sr-only">
                          {' '}
                          {line.itemCode} at {line.locationCode}
                        </span>
                      </>
                    }
                  >
                    {(control) => (
                      <QuantityInput
                        {...control}
                        name={changed ? fieldName : undefined}
                        value={line.countedQuantity ?? ''}
                        onValueChange={(countedQuantity) =>
                          changeLine(line.id, { countedQuantity })
                        }
                        uom={line.unitCode}
                        step="0.0001"
                        min="0"
                      />
                    )}
                  </Field>
                )}
                {line.systemQuantity !== undefined && line.systemQuantity !== null ? (
                  <p>
                    System quantity {quantityText(line.systemQuantity)} {line.unitCode}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
        <div className={styles.stickySave}>
          <Button type="submit" disabled={pending || dirty.size === 0}>
            {pending ? 'Saving…' : 'Save counts'}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
