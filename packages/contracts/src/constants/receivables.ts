// Moved from `receivables.ts` so client files can read them without the zod schemas; that file re-exports them.

export const PAYMENT_STATUSES = [
  'submitted',
  'verified',
  'rejected',
  'withdrawn',
  'reversed',
] as const;

export const PAYMENT_METHODS = ['bank_transfer', 'qr', 'wire', 'cheque', 'cash'] as const;
