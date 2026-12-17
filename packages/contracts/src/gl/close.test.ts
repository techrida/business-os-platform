import { describe, expect, it } from 'vitest';

import { postingEventType } from '../posting/registry.js';
import {
  NOT_WAIVABLE_CLOSE_ITEM_KEYS,
  SignCloseItemBodySchema,
  WaiveCloseItemBodySchema,
  YEAR_CLOSE_EVENT_TYPES,
} from './close.js';
import { PERIOD_CLOSE_ITEM_KEYS } from './periods.js';

describe('close contracts', () => {
  it('close bodies parse and refuse', () => {
    const base = { expectedVersion: 1 };

    expect(() => WaiveCloseItemBodySchema.parse(base)).toThrow();
    expect(() => WaiveCloseItemBodySchema.parse({ ...base, note: '   ' })).toThrow();
    expect(() => WaiveCloseItemBodySchema.parse({ ...base, note: 'x'.repeat(501) })).toThrow();
    expect(WaiveCloseItemBodySchema.parse({ ...base, note: 'Bank statement missing' })).toEqual({
      expectedVersion: 1,
      note: 'Bank statement missing',
    });

    expect(SignCloseItemBodySchema.parse(base)).toEqual({ expectedVersion: 1 });
    expect(SignCloseItemBodySchema.parse({ ...base, note: undefined })).toEqual({
      expectedVersion: 1,
    });

    for (const key of NOT_WAIVABLE_CLOSE_ITEM_KEYS) {
      expect(PERIOD_CLOSE_ITEM_KEYS).toContain(key);
    }

    for (const eventType of YEAR_CLOSE_EVENT_TYPES) {
      expect(postingEventType(eventType)).toBeDefined();
    }
  });
});
