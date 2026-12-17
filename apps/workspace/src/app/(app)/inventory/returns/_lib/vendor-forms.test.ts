import { describe, expect, it } from 'vitest';

import { parseVendorReturnForm } from './vendor-forms';

const PO = '11111111-1111-4111-8111-111111111111';
const WAREHOUSE = '22222222-2222-4222-8222-222222222222';
const CAB = '33333333-3333-4333-8333-333333333333';
const PHN = '44444444-4444-4444-8444-444444444444';
const MAIN = '55555555-5555-4555-8555-555555555555';
const SHELF = '66666666-6666-4666-8666-666666666666';
const S1 = '77777777-7777-4777-8777-777777777777';
const S2 = '88888888-8888-4888-8888-888888888888';

function form(fields: Record<string, string>, repeated: Record<string, readonly string[]> = {}) {
  const data = new FormData();
  data.set('purchaseOrderId', PO);
  data.set('warehouseId', WAREHOUSE);
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  for (const [name, values] of Object.entries(repeated)) {
    for (const value of values) data.append(name, value);
  }
  return data;
}

describe('a vendor return form reads back into the body the API takes', () => {
  it('reads places and serials, and needs a line and a reason', () => {
    const parsed = parseVendorReturnForm(
      form(
        {
          reason: 'Wrong colour',
          [`lines.${CAB}.place`]: `${MAIN}|`,
          [`lines.${CAB}.quantity`]: '2',
          [`lines.${PHN}.serialLocation.${S1}`]: MAIN,
          [`lines.${PHN}.serialLocation.${S2}`]: MAIN,
        },
        { [`lines.${PHN}.serialIds`]: [S1, S2] },
      ),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.body.purchaseOrderId).toBe(PO);
    expect(parsed.body.warehouseId).toBe(WAREHOUSE);
    expect(parsed.body.reason).toBe('Wrong colour');
    const cab = parsed.body.lines.find((line) => line.receiptLineId === CAB);
    const phn = parsed.body.lines.find((line) => line.receiptLineId === PHN);
    expect(cab).toEqual({ receiptLineId: CAB, locationId: MAIN, quantity: '2' });
    expect(cab).not.toHaveProperty('batchId');
    expect(phn).toMatchObject({ receiptLineId: PHN, quantity: '2', locationId: MAIN });
    expect(phn?.serialIds).toHaveLength(2);
    expect(phn?.serialIds).toEqual(expect.arrayContaining([S1, S2]));

    const twoLocations = parseVendorReturnForm(
      form(
        {
          reason: 'Wrong colour',
          [`lines.${PHN}.serialLocation.${S1}`]: MAIN,
          [`lines.${PHN}.serialLocation.${S2}`]: SHELF,
        },
        { [`lines.${PHN}.serialIds`]: [S1, S2] },
      ),
    );
    expect(twoLocations.ok).toBe(false);
    if (twoLocations.ok) return;
    expect(twoLocations.fieldErrors[`lines.${PHN}`]).toBe(
      'Choose serial numbers from one location, or return them in two lines.',
    );

    const empty = parseVendorReturnForm(
      form({
        reason: 'Wrong colour',
        [`lines.${CAB}.place`]: `${MAIN}|`,
        [`lines.${CAB}.quantity`]: '',
        [`lines.${PHN}.quantity`]: '0',
      }),
    );
    expect(empty.ok).toBe(false);
    if (empty.ok) return;
    expect(empty.fieldErrors['lines']).toBe('Choose at least one line to return.');

    const noReason = parseVendorReturnForm(
      form({
        [`lines.${CAB}.place`]: `${MAIN}|`,
        [`lines.${CAB}.quantity`]: '2',
      }),
    );
    expect(noReason.ok).toBe(false);
    if (noReason.ok) return;
    expect(noReason.fieldErrors['reason']).toBe('Enter the reason.');
  });
});
