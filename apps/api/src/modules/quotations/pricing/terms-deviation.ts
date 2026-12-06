// C09 (US-126): which terms of a quotation version differ from the customer's agreed terms. Pure: no database, no
// clock (the caller passes `now`).
import {
  isRichText,
  richTextToPlain,
  sanitizeRichText,
  type TermPreset,
  type TermsDeviation,
} from '@bos/contracts';

/** Quotation versions written from C09 on; their three terms facts enter content_sha256 (tables.md section 6). */
export const QUOTATION_TERMS_CALC_VERSION = 2;

/**
 * Terms text as plain words, whitespace collapsed, lower case. Rich text is sanitised, its list items become
 * paragraphs (so the converter adds no "- " or "1. " of its own and a bulleted set matches the same words as lines,
 * while numbers the author typed stay), then goes through the shared converter. Plain text is kept whole, so a `<`
 * or `>` the author typed still counts as words.
 */
export function normalizeTermsText(value: string): string {
  const plain = isRichText(value)
    ? richTextToPlain(
        sanitizeRichText(value)
          .replace(/<\/?(?:ul|ol)\b[^>]*>/g, '')
          .replace(/<li\b[^>]*>/g, '<p>')
          .replace(/<\/li>/g, '</p>'),
      )
    : value;
  return plain.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * `paymentTermDiffers` needs both the customer's agreed term and the quotation's term. `termsTextUnmatched` is
 * checked only when the entity has at least one saved "Terms and conditions" set; otherwise every text would count.
 */
export function detectTermsDeviation(input: {
  paymentTermId: string | null;
  customerPaymentTermId: string | null;
  termsText: string;
  termPresetTexts: readonly string[];
  now: Date;
}): TermsDeviation | null {
  const paymentTermDiffers =
    input.customerPaymentTermId !== null &&
    input.paymentTermId !== null &&
    input.paymentTermId !== input.customerPaymentTermId;
  const text = normalizeTermsText(input.termsText);
  const termsTextUnmatched =
    text !== '' &&
    input.termPresetTexts.length > 0 &&
    !input.termPresetTexts.some((p) => normalizeTermsText(p) === text);
  if (!paymentTermDiffers && !termsTextUnmatched) return null;
  return {
    paymentTermDiffers,
    termsTextUnmatched,
    customerPaymentTermId: input.customerPaymentTermId,
    detectedAt: input.now.toISOString(),
  };
}

/** Keeps the earlier `detectedAt` while the finding is the same, so a save that changes nothing keeps the hash. */
export function keepDetectedAt(
  previous: TermsDeviation | null,
  next: TermsDeviation | null,
): TermsDeviation | null {
  if (
    previous !== null &&
    next !== null &&
    previous.paymentTermDiffers === next.paymentTermDiffers &&
    previous.termsTextUnmatched === next.termsTextUnmatched &&
    previous.customerPaymentTermId === next.customerPaymentTermId
  ) {
    return { ...next, detectedAt: previous.detectedAt };
  }
  return next;
}

/** The approval fact: the author ticked the box, or the server detected a deviation. */
export function nonStandardTermsFact(
  nonStandardTerms: boolean,
  deviation: TermsDeviation | null,
): boolean {
  return nonStandardTerms || deviation !== null;
}

/** The text of every saved "Terms and conditions" set, in list order. */
export function termPresetTextsOf(presets: readonly TermPreset[]): string[] {
  return presets.filter((p) => p.kind === 'terms_conditions').map((p) => p.body);
}
