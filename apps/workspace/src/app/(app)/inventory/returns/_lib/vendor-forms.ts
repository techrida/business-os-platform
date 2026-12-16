import { CreateVendorReturnBodySchema, type CreateVendorReturnBody } from '@bos/contracts';

/**
 * Pure helper for the vendor return form (unit S35 9b). The form posts `purchaseOrderId`,
 * `warehouseId`, optional `sourceReturnLineId`, `reason`, each non-serial line's
 * `lines.<lineId>.place` (`<locationId>|<batchId or empty>`) and quantity, and each ticked serial
 * of a serial line as `lines.<lineId>.serialIds` with its hidden
 * `lines.<lineId>.serialLocation.<serialId>`.
 */

export type VendorReturnFieldErrors = Record<string, string>;

export type ParsedVendorReturn =
  | { ok: true; body: CreateVendorReturnBody }
  | { ok: false; fieldErrors: VendorReturnFieldErrors };

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

const ZERO = /^0+(?:\.0+)?$/;

export function parseVendorReturnForm(form: FormData): ParsedVendorReturn {
  const purchaseOrderId = text(form, 'purchaseOrderId').trim();
  const warehouseId = text(form, 'warehouseId').trim();
  const sourceReturnLineId = text(form, 'sourceReturnLineId').trim();
  const reason = text(form, 'reason').trim();
  const lineIds: string[] = [];
  for (const name of form.keys()) {
    const match = /^lines\.([^.]+)\.(quantity|serialIds|place)$/.exec(name);
    if (match?.[1] === undefined) continue;
    if (!lineIds.includes(match[1])) lineIds.push(match[1]);
  }

  const fieldErrors: VendorReturnFieldErrors = {};
  const lines: {
    receiptLineId: string;
    locationId: string;
    batchId?: string;
    quantity: string;
    serialIds?: string[];
  }[] = [];

  for (const lineId of lineIds) {
    const serialIds = form
      .getAll(`lines.${lineId}.serialIds`)
      .filter((value): value is string => typeof value === 'string' && value !== '');
    if (serialIds.length > 0) {
      const locations = serialIds.map((serialId) =>
        text(form, `lines.${lineId}.serialLocation.${serialId}`).trim(),
      );
      const distinct = new Set(locations.filter((location) => location !== ''));
      if (distinct.size > 1) {
        fieldErrors[`lines.${lineId}`] =
          'Choose serial numbers from one location, or return them in two lines.';
        continue;
      }
      lines.push({
        receiptLineId: lineId,
        locationId: locations[0] ?? '',
        quantity: String(serialIds.length),
        serialIds,
      });
      continue;
    }
    const quantity = text(form, `lines.${lineId}.quantity`).trim();
    if (quantity === '' || ZERO.test(quantity)) continue;
    const place = text(form, `lines.${lineId}.place`);
    const separator = place.indexOf('|');
    const locationId = separator === -1 ? place : place.slice(0, separator);
    const batchId = separator === -1 ? '' : place.slice(separator + 1);
    lines.push({
      receiptLineId: lineId,
      locationId,
      ...(batchId !== '' ? { batchId } : {}),
      quantity,
    });
  }

  const parsed = CreateVendorReturnBodySchema.safeParse({
    purchaseOrderId,
    warehouseId,
    reason,
    ...(sourceReturnLineId !== '' ? { sourceReturnLineId } : {}),
    lines,
  });
  if (parsed.success) return { ok: true, body: parsed.data };

  for (const issue of parsed.error.issues) {
    const [head, index] = issue.path;
    if (head === 'reason') {
      fieldErrors['reason'] ??= 'Enter the reason.';
    } else if (head === 'purchaseOrderId') {
      fieldErrors['purchaseOrderId'] ??= 'Choose a purchase order.';
    } else if (head === 'warehouseId') {
      fieldErrors['warehouseId'] ??= 'Choose a warehouse.';
    } else if (head === 'lines') {
      if (typeof index !== 'number') {
        fieldErrors['lines'] ??= 'Choose at least one line to return.';
      } else {
        const line = lines[index];
        const key = line === undefined ? 'lines' : `lines.${line.receiptLineId}`;
        fieldErrors[key] ??= issue.message;
      }
    } else if (typeof head === 'string') {
      fieldErrors[head] ??= issue.message;
    }
  }
  if (Object.keys(fieldErrors).length === 0) {
    fieldErrors['form'] = 'Check the form and try again.';
  }
  return { ok: false, fieldErrors };
}
