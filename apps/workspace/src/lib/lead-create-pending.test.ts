import { describe, expect, it } from 'vitest';

import {
  clearLeadCreatePending,
  consumeLeadCreateForPath,
  consumeLeadCreateUnknown,
  markLeadCreatePending,
} from './lead-create-pending';

const ACTION = '22222222-2222-4222-8222-222222222222';
const RECORD = '55555555-5555-4555-8555-555555555555';

describe('lead create pending outcome', () => {
  it('consumes a pending create only when navigating to a lead detail route', () => {
    markLeadCreatePending(ACTION);
    expect(consumeLeadCreateForPath('/leads/new')).toBeNull();
    expect(consumeLeadCreateForPath(`/leads/${RECORD}`)).toEqual({ action: ACTION, record: RECORD });
    expect(consumeLeadCreateForPath(`/leads/${RECORD}`)).toBeNull();
    clearLeadCreatePending();
  });

  it('marks a pending create unknown on stale deployment and clears on other routes', () => {
    markLeadCreatePending(ACTION);
    expect(consumeLeadCreateUnknown()).toBe(ACTION);
    expect(consumeLeadCreateUnknown()).toBeNull();
    markLeadCreatePending(ACTION);
    expect(consumeLeadCreateForPath('/leads')).toBeNull();
    expect(consumeLeadCreateUnknown()).toBeNull();
  });

  it('never exposes a record id for a non-UUID path segment', () => {
    markLeadCreatePending(ACTION);
    expect(consumeLeadCreateForPath('/leads/not-a-uuid')).toBeNull();
    expect(consumeLeadCreateUnknown()).toBeNull();
  });
});
