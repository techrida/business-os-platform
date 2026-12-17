import {
  decimalPattern,
  QUANTITY_LIMITS,
  ReceiptKindSchema,
  type ConfirmReceiptBody,
  type ReceiptKind,
} from '@bos/contracts';
import { NO_SPACES, postedAmount } from '@bos/locale';

import { toScaled, type Errors } from '../../orders/_lib/forms';

import { capText, lineCap, scaledText } from './model';

/**
 * Checks of the new-receipt form, before anything is sent. Pure. Quantities are scale-4 whole
 * numbers, never floats. The API checks again and has the last word: this only saves the person a
 * round trip. A line left empty is not part of the receipt.
 */

export const MAX_SERIALS = 1000;
export const MAX_BATCHES = 100;

export interface BatchValues {
  batchNo: string;
  quantity: string;
  expiryOn: string;
}

export interface LineValues {
  quantity: string;
  locationId: string;
  /** One serial number per line of text. */
  serials: string;
  batches: BatchValues[];
  inspection: string;
  note: string;
}

export const EMPTY_LINE: LineValues = {
  quantity: '',
  locationId: '',
  serials: '',
  batches: [],
  inspection: '',
  note: '',
};

export interface ReceiptValues {
  kind: string;
  receivedAt: string;
  location: string;
  warehouseId: string;
  deliveryNoticeId: string;
  lines: Record<string, LineValues>;
}

/** What the form needs to know about each purchase order line (from the progress route). */
export interface CapLine {
  poLineId: string;
  lineNo: number;
  kind: ReceiptKind;
  uom: string;
  requiresSerials: boolean;
  stockItem: boolean;
  itemTracking: 'none' | 'serial' | 'batch' | null;
  openQuantity: string;
  pendingQuantity: string;
}

/** Serial numbers typed one per line; blank lines and spaces around a number do not count. */
export function splitSerials(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

function isRealDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (m === null) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** The contract's quantity shape: up to 14 whole digits and 4 decimals. */
const QUANTITY_SHAPE = decimalPattern(QUANTITY_LIMITS);

export function parseReceipt(
  purchaseOrderId: string,
  values: ReceiptValues,
  lines: readonly CapLine[],
): { ok: true; body: ConfirmReceiptBody } | { ok: false; errors: Errors } {
  const errors: Errors = {};

  const kind = ReceiptKindSchema.safeParse(values.kind);
  if (!kind.success) errors['kind'] = 'Choose whether this is goods or a service.';

  const receivedAt = values.receivedAt.trim();
  if (!isRealDate(receivedAt)) errors['receivedAt'] = 'Use a real date, such as 2026-11-09.';

  const location = values.location.trim();
  if (location.length > 200) errors['location'] = 'Keep the location under 200 characters.';

  const out: ConfirmReceiptBody['lines'] = [];
  if (kind.success) {
    for (const line of lines) {
      if (line.kind !== kind.data) continue;
      const v = values.lines[line.poLineId];
      if (v === undefined) continue;
      const key = (field: string): string => `${line.poLineId}.${field}`;
      const quantity = postedAmount(v.quantity);
      const serialNos = splitSerials(v.serials);

      if (quantity === '') {
        if (serialNos.length > 0) {
          errors[key('quantity')] =
            'Enter the quantity these serial numbers belong to, or clear them.';
        }
        continue;
      }

      if (/\s/.test(quantity)) {
        errors[key('quantity')] = NO_SPACES;
        continue;
      }
      const q = QUANTITY_SHAPE.test(quantity) ? toScaled(quantity, QUANTITY_LIMITS.scale) : null;
      if (q === null) {
        errors[key('quantity')] = 'Use a number with up to 4 decimal places.';
        continue;
      }
      if (q === 0n) {
        errors[key('quantity')] = 'Enter more than zero, or leave the line empty to skip it.';
        continue;
      }
      const cap = lineCap(line);
      if (cap === 0n) {
        errors[key('quantity')] =
          'Nothing is left to receive on this line. Receipts and drafts already cover what was ordered.';
        continue;
      }
      if (q > cap) {
        errors[key('quantity')] =
          `Only ${capText(line)} ${line.uom} can still be received on this line. Receipts and drafts already cover the rest.`;
        continue;
      }

      let serialsOk = true;
      if (line.requiresSerials) {
        if (q % 10000n !== 0n) {
          errors[key('quantity')] = 'This item tracks serial numbers, so receive whole units.';
          continue;
        }
        const units = q / 10000n;
        if (units > BigInt(MAX_SERIALS)) {
          errors[key('quantity')] =
            `Receive at most ${MAX_SERIALS} units of a serial-tracked item in one receipt.`;
          continue;
        }
        if (serialNos.length !== Number(units)) {
          errors[key('serials')] =
            `Enter ${units} serial number${units === 1n ? '' : 's'}, one per line. You entered ${serialNos.length}.`;
          serialsOk = false;
        } else if (serialNos.some((s) => s.length > 100)) {
          errors[key('serials')] = 'A serial number can be at most 100 characters.';
          serialsOk = false;
        } else {
          const seen = new Set<string>();
          const twice = serialNos.find((s) => (seen.has(s) ? true : (seen.add(s), false)));
          if (twice !== undefined) {
            errors[key('serials')] =
              `Serial numbers must all be different. "${twice}" is there twice.`;
            serialsOk = false;
          }
        }
      } else if (serialNos.length > 0) {
        errors[key('serials')] = 'This item does not take serial numbers. Clear them.';
        serialsOk = false;
      }

      const inspection = v.inspection.trim();
      const note = v.note.trim();
      if (inspection.length > 500) {
        errors[key('inspection')] = 'Keep the inspection result under 500 characters.';
        serialsOk = false;
      }
      if (note.length > 1000) {
        errors[key('note')] = 'Keep the discrepancy note under 1000 characters.';
        serialsOk = false;
      }
      if (!serialsOk) continue;

      if (line.stockItem && v.locationId === '') {
        errors[key('location')] = 'Choose where this stock goes.';
        continue;
      }

      let batches: BatchValues[] | undefined;
      if (line.stockItem && line.itemTracking === 'batch') {
        const rows = v.batches
          .map((batch) => ({
            batchNo: batch.batchNo.trim(),
            quantity: batch.quantity.trim(),
            expiryOn: batch.expiryOn.trim(),
          }))
          .filter(
            (batch) => batch.batchNo !== '' || batch.quantity !== '' || batch.expiryOn !== '',
          );
        if (rows.length === 0) {
          errors[key('batches')] = 'Enter at least one batch for this line.';
          continue;
        }
        if (rows.length > MAX_BATCHES) {
          errors[key('batches')] = `Enter at most ${MAX_BATCHES} batches on one line.`;
          continue;
        }
        let batchError: string | undefined;
        for (const batch of rows) {
          if (batch.batchNo === '') {
            batchError = 'Each batch needs a batch number.';
            break;
          }
          if (batch.batchNo.length > 100) {
            batchError = 'A batch number can be at most 100 characters.';
            break;
          }
          const batchQuantity = QUANTITY_SHAPE.test(batch.quantity)
            ? toScaled(batch.quantity, QUANTITY_LIMITS.scale)
            : null;
          if (batchQuantity === null || batchQuantity === 0n) {
            batchError = 'Use a number above zero with up to 4 decimal places for each batch.';
            break;
          }
          if (batch.expiryOn !== '' && !isRealDate(batch.expiryOn)) {
            batchError = 'Use a real date for the expiry, such as 2027-06-30.';
            break;
          }
        }
        if (batchError !== undefined) {
          errors[key('batches')] = batchError;
          continue;
        }
        const seen = new Set<string>();
        const duplicate = rows.find((batch) =>
          seen.has(batch.batchNo) ? true : (seen.add(batch.batchNo), false),
        );
        if (duplicate !== undefined) {
          errors[key('batches')] =
            `Batch numbers must all be different. "${duplicate.batchNo}" is there twice.`;
          continue;
        }
        const batchTotal = rows.reduce(
          (total, batch) => total + toScaled(batch.quantity, QUANTITY_LIMITS.scale)!,
          0n,
        );
        if (batchTotal !== q) {
          errors[key('batches')] =
            `The batches add up to ${postedAmount(scaledText(batchTotal))}, but ${quantity} was received. Make them equal.`;
          continue;
        }
        batches = rows;
      }

      out.push({
        poLineId: line.poLineId,
        quantity,
        ...(line.stockItem ? { locationId: v.locationId } : {}),
        ...(line.stockItem && line.itemTracking === 'batch'
          ? {
              batches: (batches ?? []).map((batch) => ({
                batchNo: batch.batchNo,
                quantity: batch.quantity,
                ...(batch.expiryOn !== '' ? { expiryOn: batch.expiryOn } : {}),
              })),
            }
          : {}),
        ...(line.requiresSerials ? { serials: serialNos.map((serialNo) => ({ serialNo })) } : {}),
        ...(inspection !== '' ? { inspection } : {}),
        ...(note !== '' ? { discrepancyNote: note } : {}),
      });
    }
  }

  const stockLineIds = new Set(lines.filter((line) => line.stockItem).map((line) => line.poLineId));
  const hasStockLine = out.some((line) => stockLineIds.has(line.poLineId));
  if (hasStockLine && values.warehouseId.trim() === '') {
    errors['warehouseId'] = 'Choose the warehouse the stock goes into.';
  }

  if (Object.keys(errors).length === 0 && out.length === 0) {
    errors['lines'] = 'Enter a quantity on at least one line.';
  }
  if (Object.keys(errors).length > 0 || !kind.success) return { ok: false, errors };
  return {
    ok: true,
    body: {
      purchaseOrderId,
      kind: kind.data,
      receivedAt,
      ...(hasStockLine ? { warehouseId: values.warehouseId.trim() } : {}),
      ...(values.deliveryNoticeId !== '' ? { deliveryNoticeId: values.deliveryNoticeId } : {}),
      ...(location !== '' ? { location } : {}),
      lines: out,
    },
  };
}
