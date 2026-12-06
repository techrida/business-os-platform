import { describe, expect, it } from 'vitest';

import { ALL_NAV } from './assemble';
import { MENU_ORDER } from './menu-order';

const byOrderThenId = (a: { order: number; id: string }, b: { order: number; id: string }) =>
  a.order - b.order || a.id.localeCompare(b.id);

describe('MENU_ORDER', () => {
  it('every menu entry is in the order table, in its own group', () => {
    for (const entry of ALL_NAV) {
      const row = MENU_ORDER.find((r) => r.group === entry.group);
      expect(
        row?.ids.includes(entry.id) ?? false,
        `${entry.id} (group ${entry.group}): add it to MENU_ORDER (owner: X-U02, ask the lead)`,
      ).toBe(true);
    }
  });

  it("each group draws its entries in the table's order", () => {
    const navIds = new Set(ALL_NAV.map((entry) => entry.id));
    for (const row of MENU_ORDER) {
      const drawn = ALL_NAV.filter((entry) => entry.group === row.group)
        .sort(byOrderThenId)
        .map((entry) => entry.id);
      expect(drawn, row.group).toEqual(row.ids.filter((id) => navIds.has(id)));
    }
  });

  it('the table names the eleven groups once and each id once', () => {
    expect(MENU_ORDER.map((row) => row.group)).toEqual([
      'overview',
      'work',
      'crm',
      'sales',
      'purchasing',
      'inventory',
      'projects',
      'people',
      'finance',
      'insights',
      'system',
    ]);
    const ids = MENU_ORDER.flatMap((row) => row.ids);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
