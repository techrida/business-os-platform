// Moved from `projects/projects.ts` so client files can read them without the zod schemas; that file re-exports them.

/**
 * The eight project statuses (D-P5-02): Draft -> Planned -> Active -> UAT -> Completed, with On Hold and Awaiting
 * Customer as pauses that return to Active. Completed (the only terminal success) and Cancelled are terminal.
 */
export const PROJECT_STATUSES = [
  'draft',
  'planned',
  'active',
  'on_hold',
  'awaiting_customer',
  'uat',
  'completed',
  'cancelled',
] as const;
