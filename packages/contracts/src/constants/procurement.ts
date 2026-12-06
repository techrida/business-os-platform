// Moved from `procurement.ts` so client files can read them without the zod schemas; that file re-exports them.

export const PR_REQUEST_TYPES = ['goods', 'service', 'mixed'] as const;
