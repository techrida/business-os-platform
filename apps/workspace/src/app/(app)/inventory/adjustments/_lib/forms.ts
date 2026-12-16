import { CreateStockAdjustmentBodySchema, type CreateStockAdjustmentBody } from '@bos/contracts';

import { WRITE_OFF_REASONS } from './model';

/**
 * Pure helpers for the stock adjustment form. The form posts one set of fields per line, named
 * `lines.<i>.<field>`, and each serial as another `lines.<i>.serialNos`; this reads them back into
 * the body the API takes. Empty boxes stay out of the body so a blank optional field is absent
 * rather than an empty string. Nothing here does arithmetic: quantities and values stay the text
 * the person typed, and the server is the gate.
 */

export type AdjustmentFieldErrors = Record<string, string>;

export type ParsedAdjustment =
  { ok: true; body: CreateStockAdjustmentBody } | { ok: false; fieldErrors: AdjustmentFieldErrors };

const LINE_FIELDS = [
  'itemId',
  'locationId',
  'batchId',
  'batchNo',
  'expiryOn',
  'quantityDelta',
  'unitValueNpr',
  'valueNpr',
  'openingCase',
  'expenseAccountId',
] as const;

/** Reason codes whose typed amount is a write-off, so the API takes it negative. */
const WRITE_OFF: ReadonlySet<string> = WRITE_OFF_REASONS;

const WORDS: Readonly<Record<string, string>> = {
  reasonCode: 'Choose a reason.',
  warehouseId: 'Choose a warehouse.',
  note: 'Keep the note to 1000 characters or fewer.',
  occurredOn: 'Choose a date, today or earlier.',
  itemId: 'Choose the item.',
  locationId: 'Choose the location.',
  batchId: 'Choose the batch.',
  batchNo: 'Enter a batch number, up to 100 characters.',
  expiryOn: 'Choose the expiry date.',
  quantityDelta: 'Enter a quantity.',
  unitValueNpr: 'Enter a unit value of 0 or more.',
  valueNpr: 'Enter a value.',
  openingCase: 'Choose the opening case.',
  expenseAccountId: 'Choose the expense account.',
  serialNos: 'Enter one serial number for each unit.',
};

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/**
 * The typed amount as the API takes it. A write-off is always a decrease, and a count variance or
 * a correction carries the direction the person chose; a leading minus is never doubled.
 */
function signedQuantity(reasonCode: string, quantity: string, direction: string): string {
  if (quantity === '') return '';
  const chosenDecrease =
    (reasonCode === 'count_variance' || reasonCode === 'correction') && direction === 'decrease';
  if (!WRITE_OFF.has(reasonCode) && !chosenDecrease) return quantity;
  return quantity.startsWith('-') ? quantity : `-${quantity}`;
}

export function parseAdjustmentForm(form: FormData): ParsedAdjustment {
  const reasonCode = text(form, 'reasonCode').trim();

  const indexes = new Set<number>();
  for (const name of form.keys()) {
    const match = /^lines\.(\d{1,3})\./.exec(name);
    if (match?.[1] !== undefined) indexes.add(Number(match[1]));
  }

  const lines = [...indexes]
    .sort((a, b) => a - b)
    .map((index) => {
      const typed: Record<string, string> = {};
      for (const field of LINE_FIELDS) typed[field] = text(form, `lines.${index}.${field}`).trim();
      const quantity = signedQuantity(
        reasonCode,
        typed['quantityDelta'] ?? '',
        text(form, `lines.${index}.direction`),
      );
      const serialNos = form
        .getAll(`lines.${index}.serialNos`)
        .flatMap((value) => (typeof value === 'string' ? value.split(/\r?\n/) : []))
        .map((serialNo) => serialNo.trim())
        .filter((serialNo) => serialNo !== '');

      const line: Record<string, unknown> = {};
      for (const field of LINE_FIELDS) {
        if (field === 'quantityDelta') continue;
        const value = typed[field] ?? '';
        if (value !== '') line[field] = value;
      }
      if (quantity !== '') line['quantityDelta'] = quantity;
      if (serialNos.length > 0) line['serialNos'] = serialNos;
      return line;
    });

  const candidate: Record<string, unknown> = { lines };
  if (reasonCode !== '') candidate['reasonCode'] = reasonCode;
  const warehouseId = text(form, 'warehouseId').trim();
  if (warehouseId !== '') candidate['warehouseId'] = warehouseId;
  const note = text(form, 'note').trim();
  if (note !== '') candidate['note'] = note;
  const occurredOn = text(form, 'occurredOn').trim();
  if (occurredOn !== '') candidate['occurredOn'] = occurredOn;

  const parsed = CreateStockAdjustmentBodySchema.safeParse(candidate);
  if (parsed.success) return { ok: true, body: parsed.data };

  const fieldErrors: AdjustmentFieldErrors = {};
  for (const issue of parsed.error.issues) {
    const [head, index, field] = issue.path;
    if (head === 'lines') {
      if (typeof index !== 'number') {
        fieldErrors['lines'] ??= 'Add at least one line.';
        continue;
      }
      if (field === undefined) {
        fieldErrors[`lines.${index}`] ??= 'Check this line.';
        continue;
      }
      const name = String(field);
      fieldErrors[`lines.${index}.${name}`] ??= WORDS[name] ?? issue.message;
    } else if (typeof head === 'string') {
      fieldErrors[head] ??= WORDS[head] ?? issue.message;
    }
  }
  if (Object.keys(fieldErrors).length === 0) {
    fieldErrors['form'] = 'Check the form and try again.';
  }
  return { ok: false, fieldErrors };
}
