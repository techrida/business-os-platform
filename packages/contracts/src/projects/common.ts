// Shared building blocks of the P5 contracts (projects and delivery, US-204 to US-219): ids, dates, the NPR
// approval thresholds and a decimal-exact way to compare signed money strings. Pure: no I/O.
import { z } from 'zod';

import { CurrencySchema, DecimalString } from '../money.js';

export const p5Id = z.guid().toLowerCase();
export const p5Date = z.iso.date();
export const p5DateTime = z.iso.datetime({ offset: true });

/** Optimistic concurrency, as every other write in the API: the version the caller last read. */
export const P5ExpectedVersionSchema = z.number().int().min(1);

/** A short reason a person types (a return, a rejection, a waiver, a manual project). */
export const P5ReasonSchema = z.string().trim().min(1).max(2000);

/**
 * The approval thresholds of the PRD's threshold table, in NPR: Management from NPR 100,000.01, the Founder above
 * NPR 1,000,000. Foreign-currency amounts are compared on their NPR equivalent.
 */
export const P5_MANAGEMENT_THRESHOLD_NPR = '100000.00' as const;
export const P5_FOUNDER_THRESHOLD_NPR = '1000000.00' as const;

/** D-P5-08: a change request whose NPR equivalent, added or removed, is above this needs a signed addendum. */
export const CR_ADDENDUM_THRESHOLD_NPR = '100000.00' as const;

/** A signed decimal string as an exact count of hundredths (paisa). Money strings carry at most two decimals. */
export function decimalToHundredths(value: string): bigint {
  const parsed = DecimalString.parse(value);
  const negative = parsed.startsWith('-');
  const unsigned = negative ? parsed.slice(1) : parsed;
  const [whole = '0', fraction = ''] = unsigned.split('.');
  const hundredths = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -hundredths : hundredths;
}

/**
 * Whether every value is a well-formed money string. Refinements check this first: Zod runs them even when a field
 * already failed, and the helpers below throw on a malformed value.
 */
export function allDecimals(values: readonly (string | null | undefined)[]): boolean {
  return values.every((v) => typeof v === 'string' && DecimalString.safeParse(v).success);
}

/** -1, 0 or 1: the sign of a well-formed decimal string. */
export function decimalSign(value: string): -1 | 0 | 1 {
  const hundredths = decimalToHundredths(value);
  return hundredths < 0n ? -1 : hundredths > 0n ? 1 : 0;
}

/** The magnitude of a signed decimal string, as a decimal string with two places: `-1500.5` gives `1500.50`. */
export function decimalMagnitude(value: string): string {
  const hundredths = decimalToHundredths(value);
  const abs = hundredths < 0n ? -hundredths : hundredths;
  const whole = abs / 100n;
  const fraction = (abs % 100n).toString().padStart(2, '0');
  return `${whole.toString()}.${fraction}`;
}

/** -1, 0 or 1 as `a` is below, equal to or above `b`. Exact: no floating point. */
export function compareDecimal(a: string, b: string): -1 | 0 | 1 {
  const x = decimalToHundredths(a);
  const y = decimalToHundredths(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Whether the magnitude of a signed NPR amount is strictly above `threshold` (a descope counts like an addition). */
export function magnitudeAbove(amount: string, threshold: string): boolean {
  return compareDecimal(decimalMagnitude(amount), threshold) > 0;
}

/**
 * Which approval band an NPR magnitude falls in: `base` up to NPR 100,000, `management` above it up to NPR
 * 1,000,000, `founder` above that. The workflow decides the steps; this is for labels and tests.
 */
export type P5ApprovalBand = 'base' | 'management' | 'founder';
export function approvalBandOf(amountNpr: string): P5ApprovalBand {
  if (magnitudeAbove(amountNpr, P5_FOUNDER_THRESHOLD_NPR)) return 'founder';
  if (magnitudeAbove(amountNpr, P5_MANAGEMENT_THRESHOLD_NPR)) return 'management';
  return 'base';
}

/**
 * An amount in its document currency with its NPR equivalent. The equivalent is what thresholds compare (the
 * statutory books are NPR); for an NPR amount the two must be equal.
 */
export const P5MoneyWithNprSchema = z
  .strictObject({
    amount: DecimalString,
    currency: CurrencySchema,
    nprEquivalent: DecimalString,
  })
  .superRefine((m, ctx) => {
    // A malformed amount already failed its field; comparing it would throw.
    if (!allDecimals([m.amount, m.nprEquivalent])) return;
    if (m.currency === 'NPR' && compareDecimal(m.amount, m.nprEquivalent) !== 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['nprEquivalent'],
        message: 'An NPR amount is its own NPR equivalent',
      });
    }
    if (decimalSign(m.amount) !== decimalSign(m.nprEquivalent)) {
      ctx.addIssue({
        code: 'custom',
        path: ['nprEquivalent'],
        message: 'The NPR equivalent must have the same sign as the amount',
      });
    }
  });
export type P5MoneyWithNpr = z.infer<typeof P5MoneyWithNprSchema>;
