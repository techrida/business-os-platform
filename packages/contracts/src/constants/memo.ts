// Moved from `memo.ts` so client files can read them without the zod schemas; that file re-exports them.

export const MEMO_STATUSES = ['draft', 'submitted', 'approved', 'returned', 'rejected'] as const;

/** How many "Recommended by" signers a memo can name. The form and the API both read this one number. */
export const MEMO_MAX_RECOMMENDERS = 20;
