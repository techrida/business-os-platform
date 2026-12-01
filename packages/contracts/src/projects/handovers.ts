// Sales-to-delivery handover (US-204, US-205, D-P5-15): the mandatory checklist Sales or PMO completes, and the
// Project Manager's accept or return. Two returns alert PMO and the Operations Head.
import { z } from 'zod';

import { P5ExpectedVersionSchema, P5ReasonSchema, p5DateTime, p5Id } from './common.js';

export const HANDOVER_STATUSES = ['draft', 'submitted', 'returned', 'accepted'] as const;
export const HandoverStatusSchema = z.enum(HANDOVER_STATUSES);
export type HandoverStatus = z.infer<typeof HandoverStatusSchema>;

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
export const HandoverChecklistItemSchema = z.enum(HANDOVER_CHECKLIST_ITEMS);
export type HandoverChecklistItem = z.infer<typeof HandoverChecklistItemSchema>;

/** D-P5-15: after this many returns of one handover, PMO and the Operations Head are alerted. */
export const HANDOVER_RETURN_ESCALATION_COUNT = 2;

/** Whether the handover has been returned often enough to alert PMO and the Operations Head (D-P5-15). */
export function handoverNeedsEscalation(returnCount: number): boolean {
  return returnCount >= HANDOVER_RETURN_ESCALATION_COUNT;
}

export const HandoverChecklistEntrySchema = z.strictObject({
  item: HandoverChecklistItemSchema,
  /** What Sales wrote for the item. An item counts as complete only when this is not blank. */
  content: z.string().max(20000),
  /** Supporting documents (contract, PO, signed quotation). */
  documentIds: z.array(p5Id).default([]),
});
export type HandoverChecklistEntry = z.infer<typeof HandoverChecklistEntrySchema>;

/** The required items that are missing or blank; empty when the checklist may be submitted. */
export function missingHandoverItems(
  entries: readonly Pick<HandoverChecklistEntry, 'item' | 'content'>[],
): HandoverChecklistItem[] {
  return HANDOVER_CHECKLIST_ITEMS.filter(
    (item) => !entries.some((e) => e.item === item && e.content.trim().length > 0),
  );
}

export const HandoverDtoSchema = z.strictObject({
  id: p5Id,
  salesOrderId: p5Id,
  quotationId: p5Id.nullable(),
  customerPartyId: p5Id,
  status: HandoverStatusSchema,
  checklist: z.array(HandoverChecklistEntrySchema),
  proposedProjectManagerUserId: p5Id.nullable(),
  submittedAt: p5DateTime.nullable(),
  submittedByUserId: p5Id.nullable(),
  /** Accept records the actor and the time (US-205). */
  decidedAt: p5DateTime.nullable(),
  decidedByUserId: p5Id.nullable(),
  returnReason: z.string().nullable(),
  returnCount: z.number().int().min(0),
  /** The Draft project created on acceptance (US-206); null until then. */
  projectId: p5Id.nullable(),
  version: z.number().int().min(1),
});
export type HandoverDto = z.infer<typeof HandoverDtoSchema>;

/** Save the checklist while drafting or after a return. */
export const SaveHandoverBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  checklist: z
    .array(HandoverChecklistEntrySchema)
    .refine((entries) => new Set(entries.map((e) => e.item)).size === entries.length, {
      message: 'Each checklist item appears once',
    }),
  proposedProjectManagerUserId: p5Id.nullable().optional(),
});
export type SaveHandoverBody = z.infer<typeof SaveHandoverBodySchema>;

/** Submit: the API refuses while `missingHandoverItems` is not empty (US-204). */
export const SubmitHandoverBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});

/** The Project Manager accepts or returns. A return requires a reason (US-205). */
export const DecideHandoverBodySchema = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('accept'),
    expectedVersion: P5ExpectedVersionSchema,
  }),
  z.strictObject({
    decision: z.literal('return'),
    expectedVersion: P5ExpectedVersionSchema,
    reason: P5ReasonSchema,
  }),
]);
export type DecideHandoverBody = z.infer<typeof DecideHandoverBodySchema>;
