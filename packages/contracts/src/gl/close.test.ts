import { describe, expect, it } from 'vitest';

import { postingEventType } from '../posting/registry.js';
import { NOT_WAIVABLE_CLOSE_ITEM_KEYS, YEAR_CLOSE_EVENT_TYPES } from './close.js';
import { PERIOD_CLOSE_ITEM_KEYS } from './periods.js';

describe('close contracts', () => {
  it('close item keys and year-close event types are registered', () => {
    for (const key of NOT_WAIVABLE_CLOSE_ITEM_KEYS) {
      expect(PERIOD_CLOSE_ITEM_KEYS).toContain(key);
    }

    for (const eventType of YEAR_CLOSE_EVENT_TYPES) {
      expect(postingEventType(eventType)).toBeDefined();
    }
  });
});
