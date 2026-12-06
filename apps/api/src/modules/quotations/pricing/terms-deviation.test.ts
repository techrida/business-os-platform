// Unit tests of the C09 terms-deviation rules (pure, no database).
import type { TermsDeviation } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  detectTermsDeviation,
  keepDetectedAt,
  nonStandardTermsFact,
  normalizeTermsText,
} from './terms-deviation';

const TERM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TERM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOW = new Date('2026-12-06T09:00:00.000Z');

const detect = (over: Partial<Parameters<typeof detectTermsDeviation>[0]> = {}) =>
  detectTermsDeviation({
    paymentTermId: null,
    customerPaymentTermId: null,
    termsText: '',
    termPresetTexts: [],
    now: NOW,
    ...over,
  });

describe('terms deviation', () => {
  it('T1 normalizes rich text', () => {
    expect(normalizeTermsText('<p>Net&nbsp;30 <b>days</b></p>')).toBe('net 30 days');
    // Plain text with comparison signs is not markup: different numbers stay different.
    const rebate = (n: string) => `Rebate applies for quantities < ${n} or > 500 units.`;
    expect(normalizeTermsText(rebate('100'))).toBe(
      'rebate applies for quantities < 100 or > 500 units.',
    );
    expect(normalizeTermsText(rebate('100'))).not.toBe(normalizeTermsText(rebate('200')));
    // List bullets and numbers are layout: the same words as lines or paragraphs match the list.
    const words = 'deposit due balance on delivery';
    expect(normalizeTermsText('<ul><li>Deposit due</li><li>Balance on delivery</li></ul>')).toBe(
      words,
    );
    expect(normalizeTermsText('<ol><li>Deposit due</li><li>Balance on delivery</li></ol>')).toBe(
      words,
    );
    expect(normalizeTermsText('<p>Deposit due</p><p>Balance on delivery</p>')).toBe(words);
    expect(normalizeTermsText('Deposit due\nBalance on delivery')).toBe(words);
    expect(
      normalizeTermsText('<ul><li>Deposit due<ul><li>Balance on delivery</li></ul></li></ul>'),
    ).toBe(words);
    expect(normalizeTermsText('<ul><li><ul><li>Deposit due</li></ul></li></ul>')).toBe(
      'deposit due',
    );
    // Numbers and hyphens the author typed are words, not list layout.
    expect(normalizeTermsText('<p>1. Deposit due</p>')).not.toBe(
      normalizeTermsText('<p>2. Deposit due</p>'),
    );
    expect(normalizeTermsText('<p>- 30 days</p>')).toBe('- 30 days');
  });

  it('T2 payment term differs only when the customer has one', () => {
    expect(detect({ customerPaymentTermId: TERM_A, paymentTermId: TERM_B })).toEqual({
      paymentTermDiffers: true,
      termsTextUnmatched: false,
      customerPaymentTermId: TERM_A,
      detectedAt: NOW.toISOString(),
    });
    expect(detect({ customerPaymentTermId: null, paymentTermId: TERM_B })).toBeNull();
    expect(detect({ customerPaymentTermId: TERM_A, paymentTermId: null })).toBeNull();
  });

  it('T3 text matching a saved set is standard; no saved sets means no text check', () => {
    const presets = ['<p>Net 30 days</p>'];
    expect(detect({ termPresetTexts: presets, termsText: 'net 30  days' })).toBeNull();
    expect(detect({ termPresetTexts: presets, termsText: 'Net 45' })).toMatchObject({
      paymentTermDiffers: false,
      termsTextUnmatched: true,
    });
    expect(detect({ termPresetTexts: [], termsText: 'Net 45' })).toBeNull();
  });

  it('T4 keeps detectedAt while the finding is unchanged', () => {
    const previous: TermsDeviation = {
      paymentTermDiffers: true,
      termsTextUnmatched: false,
      customerPaymentTermId: TERM_A,
      detectedAt: '2026-12-01T00:00:00.000Z',
    };
    const later = { ...previous, detectedAt: NOW.toISOString() };
    expect(keepDetectedAt(previous, later)?.detectedAt).toBe('2026-12-01T00:00:00.000Z');
    const changed = { ...later, termsTextUnmatched: true };
    expect(keepDetectedAt(previous, changed)?.detectedAt).toBe(NOW.toISOString());
    expect(keepDetectedAt(previous, null)).toBeNull();
  });

  it('T5 the fact is ticked or detected', () => {
    const deviation: TermsDeviation = {
      paymentTermDiffers: false,
      termsTextUnmatched: true,
      customerPaymentTermId: null,
      detectedAt: NOW.toISOString(),
    };
    expect(nonStandardTermsFact(false, null)).toBe(false);
    expect(nonStandardTermsFact(true, null)).toBe(true);
    expect(nonStandardTermsFact(false, deviation)).toBe(true);
  });
});
