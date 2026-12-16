import { describe, expect, it } from 'vitest';

import { parseAdjustmentForm } from './forms';

const WAREHOUSE = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';
const LOCATION = '33333333-3333-4333-8333-333333333333';

function form(fields: Record<string, string>, serials: Record<string, readonly string[]> = {}) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  for (const [name, values] of Object.entries(serials)) {
    for (const value of values) data.append(name, value);
  }
  return data;
}

function adjustment(overrides: Record<string, string> = {}) {
  return form({
    reasonCode: 'damage',
    warehouseId: WAREHOUSE,
    occurredOn: '2083-02-10',
    note: '',
    'lines.0.itemId': ITEM,
    'lines.0.locationId': LOCATION,
    'lines.0.quantityDelta': '3',
    'lines.0.unitValueNpr': '',
    ...overrides,
  });
}

describe('a stock adjustment form reads back into the body the API takes', () => {
  it('parses lines and makes write-off quantities negative', () => {
    const parsed = parseAdjustmentForm(
      form(
        {
          reasonCode: 'damage',
          warehouseId: WAREHOUSE,
          occurredOn: '2083-02-10',
          'lines.0.itemId': ITEM,
          'lines.0.locationId': LOCATION,
          'lines.0.quantityDelta': '3',
          'lines.0.unitValueNpr': '',
        },
        { 'lines.0.serialNos': ['SN-1001', 'SN-1002'] },
      ),
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.body.reasonCode).toBe('damage');
    // Empty boxes stay out of the body: a blank unit value is not an empty string.
    expect(parsed.body.note).toBeUndefined();
    const line = parsed.body.lines[0];
    expect(line?.quantityDelta).toBe('-3');
    expect(line !== undefined && 'unitValueNpr' in line).toBe(false);
    expect(line?.serialNos).toEqual(['SN-1001', 'SN-1002']);
  });

  it('keeps a chosen decrease negative and a chosen increase positive', () => {
    const base = {
      reasonCode: 'count_variance',
      warehouseId: WAREHOUSE,
      'lines.0.itemId': ITEM,
      'lines.0.locationId': LOCATION,
      'lines.0.quantityDelta': '2',
    };
    const down = parseAdjustmentForm(form({ ...base, 'lines.0.direction': 'decrease' }));
    const up = parseAdjustmentForm(form({ ...base, 'lines.0.direction': 'increase' }));
    expect(down.ok && down.body.lines[0]?.quantityDelta).toBe('-2');
    expect(up.ok && up.body.lines[0]?.quantityDelta).toBe('2');
  });

  it('says which line field is wrong when the body does not fit', () => {
    const parsed = parseAdjustmentForm(adjustment({ 'lines.0.itemId': '' }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.fieldErrors['lines.0.itemId']).toBeDefined();
  });
});
