// Moved from `sales-classification.ts` so client files can read them without the zod schemas; that file re-exports them.

export const SUPPLY_TYPES = ['goods', 'service', 'mixed'] as const;

export function formatHsCode(digits: string): string {
  return [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 8), digits.slice(8)]
    .filter(Boolean)
    .join('.');
}
