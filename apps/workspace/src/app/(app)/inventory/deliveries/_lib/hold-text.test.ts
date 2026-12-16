import { describe, expect, it } from 'vitest';

import { liveHoldReason, storedHoldReason } from './hold-text';

describe('delivery hold text', () => {
  it('names each live release kind and manual releaser', () => {
    expect(
      liveHoldReason(
        { held: false, kind: 'advance_paid', reason: null, releasedBy: null, releasedAt: null },
        null,
      ),
    ).toBe('Advance paid');
    expect(
      liveHoldReason(
        { held: false, kind: 'credit_terms', reason: null, releasedBy: null, releasedAt: null },
        null,
      ),
    ).toBe('Credit terms');
    expect(
      liveHoldReason(
        { held: false, kind: 'manual', reason: 'reason', releasedBy: null, releasedAt: null },
        'Rich Moneyworth',
      ),
    ).toBe('Released by Rich Moneyworth');
    expect(
      liveHoldReason(
        { held: false, kind: 'manual', reason: 'reason', releasedBy: null, releasedAt: null },
        null,
      ),
    ).toBe('Released');
    expect(
      liveHoldReason(
        { held: false, kind: null, reason: null, releasedBy: null, releasedAt: null },
        null,
      ),
    ).toBe('No advance needed');
  });

  it('names stored release kinds', () => {
    expect(storedHoldReason('advance_paid')).toBe('Advance paid');
    expect(storedHoldReason('override')).toBe('Released');
    expect(storedHoldReason('credit_terms')).toBe('Credit terms');
    expect(storedHoldReason('no_advance')).toBe('No advance needed');
  });
});
