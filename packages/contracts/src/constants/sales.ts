// Moved from `sales.ts` so client files can read them without the zod schemas; that file re-exports them.

export const SALES_ORDER_STATUSES = ['draft', 'confirmed', 'completed', 'cancelled'] as const;
