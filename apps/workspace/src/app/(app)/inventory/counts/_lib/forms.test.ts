import { describe, expect, it } from 'vitest';

import { parseCountLinesForm } from './forms';

const LINE = '11111111-1111-4111-8111-111111111111';

function form(entries: [string, string][]): FormData {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

describe('stock count form parsing', () => {
  it('uses the serial list length when a serial quantity is blank', () => {
    const parsed = parseCountLinesForm(
      form([
        ['lines.0.lineId', LINE],
        ['lines.0.countedQuantity', ''],
        ['lines.0.serialNos', 'SN-1'],
        ['lines.0.serialNos', 'SN-2'],
      ]),
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.body.lines).toEqual([
      { lineId: LINE, countedQuantity: '2', serialNos: ['SN-1', 'SN-2'] },
    ]);
  });

  it('refuses a blank quantity on a plain line', () => {
    const parsed = parseCountLinesForm(
      form([
        ['lines.0.lineId', LINE],
        ['lines.0.countedQuantity', ''],
      ]),
    );

    expect(parsed.ok).toBe(false);
  });
});
