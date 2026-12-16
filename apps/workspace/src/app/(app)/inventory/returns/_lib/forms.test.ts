import { describe, expect, it } from 'vitest';

import { parseCustomerReturnForm } from './forms';

const ORDER = '11111111-1111-4111-8111-111111111111';
const CAB = '22222222-2222-4222-8222-222222222222';
const PHN = '33333333-3333-4333-8333-333333333333';
const P1 = '44444444-4444-4444-8444-444444444444';
const P2 = '55555555-5555-4555-8555-555555555555';

function form(fields: Record<string, string>, repeated: Record<string, readonly string[]> = {}) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  for (const [name, values] of Object.entries(repeated)) {
    for (const value of values) data.append(name, value);
  }
  return data;
}

describe('a customer return form reads back into the body the API takes', () => {
  it('reads lines, takes serial quantity from the ticks, and needs a line', () => {
    const parsed = parseCustomerReturnForm(
      form(
        {
          deliveryOrderId: ORDER,
          reason: 'Damaged box',
          [`lines.${CAB}.quantity`]: '2',
        },
        { [`lines.${PHN}.serialIds`]: [P1, P2] },
      ),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.body.deliveryOrderId).toBe(ORDER);
    expect(parsed.body.reason).toBe('Damaged box');
    const cab = parsed.body.lines.find((line) => line.deliveryOrderLineId === CAB);
    const phn = parsed.body.lines.find((line) => line.deliveryOrderLineId === PHN);
    expect(cab).toMatchObject({ quantity: '2' });
    expect(phn?.quantity).toBe('2');
    expect(phn?.serialIds).toHaveLength(2);
    expect(phn?.serialIds).toEqual(expect.arrayContaining([P1, P2]));

    const empty = parseCustomerReturnForm(
      form({
        deliveryOrderId: ORDER,
        reason: 'Damaged box',
        [`lines.${CAB}.quantity`]: '',
        [`lines.${PHN}.quantity`]: '0',
      }),
    );
    expect(empty.ok).toBe(false);
    if (empty.ok) return;
    expect(empty.fieldErrors['lines']).toBe('Choose at least one line to return.');

    const noReason = parseCustomerReturnForm(
      form({ deliveryOrderId: ORDER, [`lines.${CAB}.quantity`]: '2' }),
    );
    expect(noReason.ok).toBe(false);
    if (noReason.ok) return;
    expect(noReason.fieldErrors['reason']).toBe('Enter the reason.');
  });
});
