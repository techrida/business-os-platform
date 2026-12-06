// Moved from `projects/handovers.ts` so client files can read them without the zod schemas; that file re-exports them.
import type { HandoverChecklistEntry, HandoverChecklistItem } from '../projects/handovers.js';

export const HANDOVER_STATUSES = ['draft', 'submitted', 'returned', 'accepted'] as const;

/**
 * The checklist items US-204 requires before a handover can be submitted: scope, exclusions, payment plan,
 * milestones, customer access and risks, plus the terms and dependencies delivery needs.
 */
export const HANDOVER_CHECKLIST_ITEMS = [
  'scope',
  'exclusions',
  'commercial_terms',
  'payment_plan',
  'milestones',
  'customer_access',
  'risks',
  'dependencies',
] as const;

/** The required items that are missing or blank; empty when the checklist may be submitted. */
export function missingHandoverItems(
  entries: readonly Pick<HandoverChecklistEntry, 'item' | 'content'>[],
): HandoverChecklistItem[] {
  return HANDOVER_CHECKLIST_ITEMS.filter(
    (item) => !entries.some((e) => e.item === item && e.content.trim().length > 0),
  );
}
