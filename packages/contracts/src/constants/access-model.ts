// Moved from `access-model.ts` so client files can read them without the zod schemas; that file re-exports them.

/** A department membership's rank. A head leads the department, a manager leads staff, staff do the work. */
export const ACCESS_LEVELS = ['staff', 'manager', 'head'] as const;
