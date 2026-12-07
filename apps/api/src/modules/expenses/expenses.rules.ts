// Pure pieces of the expenses module (P7 unit H14): the claim states, FX maths in 2 places, BS month keys, the error
// shapes and the DB-constraint-to-HTTP mapping. No I/O.
import { type ExpenseClaimStatus } from '@bos/contracts';
import { toBs } from '@bos/locale';
import { bandFor, Dec, type ApprovalBand, type BandThresholds } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { pgError } from '../invoices/invoice-support';

export const EXPENSE_CLAIM_SERIES = 'EXP';
export const EXPENSE_CLAIM_OWNER_TYPE = 'expense_claim';
export const EXPENSE_RECEIPT_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Claim statuses whose header and lines may change. */
export const EXPENSE_EDITABLE: readonly ExpenseClaimStatus[] = ['draft', 'returned'];
/** Statuses that count towards the per-day and per-month limits of other claims. */
export const EXPENSE_COUNTED: readonly ExpenseClaimStatus[] = [
  'submitted',
  'approved',
  'settled',
  'paid',
];
/** Statuses a claim may be cancelled from (H14; H15 keeps this list). */
export const EXPENSE_CANCELLABLE: readonly ExpenseClaimStatus[] = [
  'draft',
  'returned',
  'submitted',
];
/** The largest value of a numeric(18,2) column. */
export const MAX_NPR = '9999999999999999.99';

export const notFound = (what: string) =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });
export const conflict = (message: string) => new ConflictException({ code: 'conflict', message });
export const badRequest = (message: string) =>
  new BadRequestException({ code: 'bad_request', message });
export const forbidden = (message: string) =>
  new ForbiddenException({ code: 'forbidden', reason: 'no_permission', message });

/** '2026-12-07' -> the instant 2026-12-07T00:00:00+05:45 (the rate date passed to toNprSnapshot). */
export function kathmanduMidnight(day: string): Date {
  return new Date(`${day}T00:00:00+05:45`);
}

/** H15 approvals must use this reader: a partially saved or externally inverted band pair
 * requests the highest approval instead of throwing or weakening the route. */
export function expenseBandFor(amountNpr: string, bands: BandThresholds): ApprovalBand {
  if (new Dec(bands.founderNpr).lt(bands.managementNpr)) return 'founder';
  return bandFor(new Dec(amountNpr), bands);
}

/** amount x rate, rounded half-up to 2 places, as a 2-place string. */
export function toNpr(amount: string, rate: string): string {
  return new Dec(amount).times(rate).toDecimalPlaces(2, Dec.ROUND_HALF_UP).toFixed(2);
}

/** Sum of 2-place strings, as a 2-place string ('0.00' for none). */
export function sumMoney(values: readonly string[]): string {
  return values.reduce((total, value) => total.plus(value), new Dec(0)).toFixed(2);
}

/** 'YYYY-MM' of the BS month that holds the AD day (via toBs of kathmanduMidnight(day)). */
export function bsMonthKey(day: string): string {
  const b = toBs(kathmanduMidnight(day));
  return `${b.year}-${String(b.month).padStart(2, '0')}`;
}

export const claimNotEditable = () =>
  new ConflictException({
    code: 'expense_claim_not_editable',
    message: 'This claim can no longer be changed.',
  });
export const claimStatusInvalid = () =>
  new ConflictException({
    code: 'expense_claim_status_invalid',
    message: 'This claim cannot be cancelled now.',
  });
export const claimEmpty = () =>
  new ConflictException({
    code: 'expense_claim_empty',
    message: 'Add at least one line before you submit.',
  });
export const receiptRequired = (lineNos: readonly number[]) =>
  new ConflictException({
    code: 'expense_receipt_required',
    message: `Line ${lineNos.join(', ')} needs a receipt that has passed the file check.`,
  });
export const overLimit = (lineNos: readonly number[]) =>
  new ConflictException({
    code: 'expense_over_limit',
    message: `Line ${lineNos.join(', ')} is over the spending limit.`,
  });
export const categoryNameTaken = () =>
  new ConflictException({
    code: 'expense_category_name_taken',
    message: 'An active category already has this name.',
  });
export const lineTooSmall = (lineNo: number) =>
  badRequest(`Line ${lineNo} is too small to convert to NPR.`);
export const totalTooLarge = () => badRequest('The claim total is too large.');

/** Partial update keys actually sent: null is a value, undefined means leave unchanged. */
export function sentExpenseFields<T extends object>(
  body: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

/** Maps a database error to the HTTP error of this module, or null. */
export function expensesDbError(error: unknown): Error | null {
  const e = pgError(error);
  if (e?.code === '23505' && e.constraint === 'expense_categories_tenant_org_active_name_unique') {
    return categoryNameTaken();
  }
  if (e?.code === '23503') return badRequest('A linked record does not exist in this company.');
  if (e?.code === '23514') return badRequest('The values break a rule of this record.');
  return null;
}
