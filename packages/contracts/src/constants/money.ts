// Moved from `money.ts` so client files can read them without the zod schemas; that file re-exports them.

export const CURRENCIES = ['NPR', 'INR', 'USD'] as const;
