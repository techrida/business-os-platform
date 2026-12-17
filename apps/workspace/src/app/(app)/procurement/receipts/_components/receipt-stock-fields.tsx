'use client';

import { LocationPicker } from '@/components/supply/warehouse-picker';
import { SerialEntry } from '@/components/supply/serial-entry';
import { Field } from '@/components/ui/field';

import type { BatchValues } from '../_lib/forms';
import { BatchRows } from './batch-rows';
import styles from './receipt-stock-fields.module.css';

export function ReceiptStockFields(props: {
  poLineId: string;
  lineNo: number;
  tracking: 'none' | 'serial' | 'batch';
  warehouseId: string | null;
  /** Whole units received, for the serial count; null while the quantity is not a whole number. */
  units: number | null;
  locationId: string;
  onLocationChange: (locationId: string) => void;
  serials: readonly string[];
  onSerialsChange: (serialNos: string[]) => void;
  batches: readonly BatchValues[];
  onBatchesChange: (rows: BatchValues[]) => void;
  errors: Readonly<Record<string, string>>;
  disabled?: boolean;
}): React.JSX.Element {
  const {
    poLineId,
    lineNo,
    tracking,
    warehouseId,
    units,
    locationId,
    onLocationChange,
    serials,
    onSerialsChange,
    batches,
    onBatchesChange,
    errors,
    disabled,
  } = props;

  return (
    <div className={styles.stockFields}>
      <Field
        label={
          <>
            Location<span className="sr-only"> (line {lineNo})</span>
          </>
        }
        error={errors[`${poLineId}.location`]}
        hint={warehouseId === null ? 'Choose the warehouse first.' : undefined}
      >
        {() => (
          <>
            <LocationPicker
              name={`locationPick:${poLineId}`}
              label={`Location (line ${lineNo})`}
              warehouseId={warehouseId}
              value={locationId === '' ? null : locationId}
              onChange={(id) => onLocationChange(id ?? '')}
              kinds={['storage', 'quarantine']}
              disabled={disabled || warehouseId === null}
            />
            <input type="hidden" name={`location:${poLineId}`} value={locationId} />
          </>
        )}
      </Field>
      {tracking === 'batch' ? (
        <BatchRows
          poLineId={poLineId}
          lineNo={lineNo}
          rows={batches}
          onChange={onBatchesChange}
          {...(errors[`${poLineId}.batches`] === undefined
            ? {}
            : { error: errors[`${poLineId}.batches`] })}
          {...(disabled === undefined ? {} : { disabled })}
        />
      ) : null}
      {tracking === 'serial' ? (
        <Field
          label={
            <>
              Serials<span className="sr-only"> (line {lineNo})</span>
            </>
          }
          error={errors[`${poLineId}.serials`]}
        >
          {() => (
            <>
              <SerialEntry
                name={`serialEntry:${poLineId}`}
                label={
                  <>
                    Serial numbers<span className="sr-only"> (line {lineNo})</span>
                  </>
                }
                count={units ?? 0}
                value={serials}
                onChange={onSerialsChange}
                {...(disabled === undefined ? {} : { disabled })}
              />
              <input type="hidden" name={`serials:${poLineId}`} value={serials.join('\n')} />
            </>
          )}
        </Field>
      ) : null}
    </div>
  );
}
