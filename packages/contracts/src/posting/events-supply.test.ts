import { describe, expect, it } from 'vitest';

import { SUPPLY_POSTING_EVENTS } from './events-supply.js';
import { postingEventType } from './registry.js';

describe('Supply posting events', () => {
  it('declares the ten Supply events in the posting registry', () => {
    expect(SUPPLY_POSTING_EVENTS).toHaveLength(10);
    expect(SUPPLY_POSTING_EVENTS.every((e) => e.owner === 'supply')).toBe(true);
    const types = SUPPLY_POSTING_EVENTS.map((e) => e.eventType);
    expect(new Set(types).size).toBe(types.length);
    for (const event of SUPPLY_POSTING_EVENTS) {
      if (!('reversedBy' in event)) continue;
      const reversal = SUPPLY_POSTING_EVENTS.find((e) => e.eventType === event.reversedBy);
      expect(reversal, event.reversedBy).toBeDefined();
      expect(reversal?.components).toEqual([]);
    }
    expect(postingEventType('supply.stock.adjusted')?.components.map((c) => c.key)).toEqual([
      'gain',
      'loss',
      'landed_cost',
      'opening_balance',
      'opening_from_expense',
      'opening_expense_credit',
      'opening_unbilled',
      'opening_unbilled_used',
    ]);
  });
});
