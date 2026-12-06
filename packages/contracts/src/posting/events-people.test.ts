import { describe, expect, it } from 'vitest';

import {
  PEOPLE_ADVANCE_WRITTEN_OFF,
  PEOPLE_EXPENSE_CLAIM_APPROVED,
  PEOPLE_POSTING_EVENTS,
} from './events-people.js';

describe('People posting events', () => {
  it('declares the two People events with their components', () => {
    expect(PEOPLE_POSTING_EVENTS.map((e) => e.eventType)).toEqual([
      PEOPLE_EXPENSE_CLAIM_APPROVED,
      PEOPLE_ADVANCE_WRITTEN_OFF,
    ]);
    expect(PEOPLE_POSTING_EVENTS.map((e) => e.components.map((c) => c.key))).toEqual([
      ['expense', 'advance_applied'],
      ['advance_written_off'],
    ]);
    expect(PEOPLE_POSTING_EVENTS.map((e) => e.owner)).toEqual(['people', 'people']);
  });
});
