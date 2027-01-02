import { describe, expect, it } from 'vitest';

import {
  clearQuoteSubmitPending,
  consumeQuoteSubmitForPath,
  markQuoteSubmitPending,
} from './quote-submit-pending';

const ACTION = '22222222-2222-4222-8222-222222222222';
const RFQ = '55555555-5555-4555-8555-555555555555';
const QUOTE = `/vendor/rfqs/${RFQ}/quote`;

describe('quote submit pending outcome', () => {
  it('consumes only when the quote page returns with sent=1', () => {
    markQuoteSubmitPending(ACTION);
    expect(consumeQuoteSubmitForPath(QUOTE, '')).toBeNull();
    expect(consumeQuoteSubmitForPath(QUOTE, 'sent=1')).toBe(ACTION);
    expect(consumeQuoteSubmitForPath(QUOTE, 'sent=1')).toBeNull();
    clearQuoteSubmitPending();
  });

  it('clears the pending action when navigating away from the quote page', () => {
    markQuoteSubmitPending(ACTION);
    expect(consumeQuoteSubmitForPath(`/vendor/rfqs/${RFQ}`, '')).toBeNull();
    expect(consumeQuoteSubmitForPath(QUOTE, 'sent=1')).toBeNull();
  });
});
