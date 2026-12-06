// C09 (US-126): which terms of a quotation version differ from the customer's agreed terms. Pure: no database, no
// clock (the caller passes `now`).
import type { TermPreset, TermsDeviation } from '@bos/contracts';

/** Quotation versions written from C09 on; their three terms facts enter content_sha256 (tables.md section 6). */
export const QUOTATION_TERMS_CALC_VERSION = 2;

export function normalizeTermsText(_html: string): string {
  throw new Error('not implemented');
}

export function detectTermsDeviation(_input: {
  paymentTermId: string | null;
  customerPaymentTermId: string | null;
  termsText: string;
  termPresetTexts: readonly string[];
  now: Date;
}): TermsDeviation | null {
  throw new Error('not implemented');
}

export function keepDetectedAt(
  _previous: TermsDeviation | null,
  _next: TermsDeviation | null,
): TermsDeviation | null {
  throw new Error('not implemented');
}

export function nonStandardTermsFact(
  _nonStandardTerms: boolean,
  _deviation: TermsDeviation | null,
): boolean {
  throw new Error('not implemented');
}

export function termPresetTextsOf(_presets: readonly TermPreset[]): string[] {
  throw new Error('not implemented');
}
