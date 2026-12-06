// Moved from `projects/change-requests.ts` so client files can read them without the zod schemas; that file re-exports them.

export const CHANGE_REQUEST_STATUSES = [
  'submitted',
  'assessing',
  'pending_internal_approval',
  'pending_customer_approval',
  'approved',
  'applied',
  'rejected',
  'withdrawn',
] as const;
