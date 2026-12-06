// Moved from `projects/pm.ts` so client files can read them without the zod schemas; that file re-exports them.

export const PM_PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;

/** Plane's relation kinds between two work items. */
export const PM_RELATION_TYPES = [
  'blocked_by',
  'relates_to',
  'duplicate',
  'start_before',
  'finish_before',
] as const;
