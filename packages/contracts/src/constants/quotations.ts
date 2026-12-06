// Moved from `quotations.ts` so client files can read them without the zod schemas; that file re-exports them.

/** Trim the insignificant fractional zeros without rounding a decimal string. */
export function trimPercent(percent: string): string {
  if (!percent.includes('.')) return percent;
  let end = percent.length;
  while (end > 0 && percent[end - 1] === '0') end -= 1;
  if (end > 0 && percent[end - 1] === '.') end -= 1;
  const trimmed = percent.slice(0, end);
  return trimmed === '' || trimmed === '-' ? '0' : trimmed;
}

/** Ten states (A2 C1). Superseded keeps a revised version readable. */
export const QUOTATION_STATUSES = [
  'draft',
  'submitted',
  'returned',
  'approved',
  'sent',
  'accepted',
  'rejected',
  'expired',
  'cancelled',
  'superseded',
] as const;
