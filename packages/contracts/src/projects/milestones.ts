// Milestones and deliverables (US-207, US-218, D-P5-06). A milestone is internal until someone shows it to the
// customer on purpose: `customerVisible` is false unless the caller sets it (carry-forward 5). Customer sign-off of a
// billing milestone makes its sales-order schedule line billable through the shared, locked
// SalesOrdersService.markBillableFromDelivery() seam, with the signed evidence; Finance then drafts the invoice.
import { z } from 'zod';

import { P5ExpectedVersionSchema, p5Date, p5DateTime, p5Id } from './common.js';

export const MILESTONE_STATUSES = [
  'planned',
  'in_progress',
  'delivered',
  'accepted',
  'cancelled',
] as const;
export const MilestoneStatusSchema = z.enum(MILESTONE_STATUSES);
export type MilestoneStatus = z.infer<typeof MilestoneStatusSchema>;

export const DELIVERABLE_STATUSES = ['pending', 'delivered', 'accepted', 'rejected'] as const;
export const DeliverableStatusSchema = z.enum(DELIVERABLE_STATUSES);
export type DeliverableStatus = z.infer<typeof DeliverableStatusSchema>;

/** The safe default: nothing is shown to the customer unless a person chose to show it. */
export const MILESTONE_CUSTOMER_VISIBLE_DEFAULT = false;

export const DeliverableInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).optional(),
  dueDate: p5Date.nullable().optional(),
});

/**
 * Create a milestone. `customerVisible` defaults to false (carry-forward 5). `salesOrderScheduleLineSeq` links a
 * billing milestone to its line in the sales order's schedule (D15); a milestone without it never bills.
 */
export const CreateMilestoneBodySchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).optional(),
  dueDate: p5Date.nullable().optional(),
  customerVisible: z.boolean().default(MILESTONE_CUSTOMER_VISIBLE_DEFAULT),
  /** Customer sign-off is needed before the milestone counts as accepted (UAT or a signed delivery note). */
  requiresCustomerSignOff: z.boolean().default(true),
  salesOrderScheduleLineSeq: z.number().int().min(1).nullable().optional(),
  deliverables: z.array(DeliverableInputSchema).default([]),
});
export type CreateMilestoneBody = z.infer<typeof CreateMilestoneBodySchema>;

/**
 * Edit a milestone. No field has a default here: a PATCH that leaves `customerVisible` out keeps it as it is rather
 * than hiding (or showing) the milestone.
 */
export const UpdateMilestoneBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).optional(),
  dueDate: p5Date.nullable().optional(),
  customerVisible: z.boolean().optional(),
  status: MilestoneStatusSchema.optional(),
});
export type UpdateMilestoneBody = z.infer<typeof UpdateMilestoneBodySchema>;

export const DeliverableDtoSchema = z.strictObject({
  id: p5Id,
  title: z.string().min(1),
  description: z.string().nullable(),
  dueDate: p5Date.nullable(),
  status: DeliverableStatusSchema,
  documentIds: z.array(p5Id),
});
export type DeliverableDto = z.infer<typeof DeliverableDtoSchema>;

export const MilestoneDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  seq: z.number().int().min(1),
  title: z.string().min(1),
  description: z.string().nullable(),
  dueDate: p5Date.nullable(),
  status: MilestoneStatusSchema,
  customerVisible: z.boolean(),
  requiresCustomerSignOff: z.boolean(),
  salesOrderScheduleLineSeq: z.number().int().min(1).nullable(),
  /** When customer sign-off (or an approved critical-finding waiver) made the linked line billable (D-P5-06). */
  billableMarkedAt: p5DateTime.nullable(),
  deliverables: z.array(DeliverableDtoSchema),
  version: z.number().int().min(1),
});
export type MilestoneDto = z.infer<typeof MilestoneDtoSchema>;

/**
 * What another module hands SalesOrdersService.markBillableFromDelivery() (D-P5-06; P7 C27): the schedule line, the
 * signed evidence, and what triggered it. A project sign-off or waiver names its project and milestone. A plain order's
 * delivery (`delivery_acknowledged`, Supply's dispatch) names neither, and only marks the order's `delivery` line.
 * The sales-order side locks the order row and is idempotent on the key.
 */
export const MarkBillableFromDeliverySchema = z
  .strictObject({
    salesOrderId: p5Id,
    scheduleLineSeq: z.number().int().min(1),
    projectId: p5Id.nullable(),
    milestoneId: p5Id.nullable(),
    trigger: z.enum([
      'uat_sign_off',
      'milestone_sign_off',
      'waiver_approved',
      'delivery_acknowledged',
    ]),
    /** The signed acceptance evidence (UAT sign-off, signed delivery note) or the approved waiver's request. */
    evidenceDocumentIds: z.array(p5Id),
    waiverApprovalRequestId: p5Id.nullable(),
    idempotencyKey: z.string().min(1).max(200),
  })
  .refine((b) => (b.trigger === 'waiver_approved') === (b.waiverApprovalRequestId !== null), {
    path: ['waiverApprovalRequestId'],
    message: 'A waiver trigger names its approved waiver, and only a waiver trigger does',
  })
  .refine((b) => b.trigger === 'waiver_approved' || b.evidenceDocumentIds.length > 0, {
    path: ['evidenceDocumentIds'],
    message: 'A sign-off needs its signed evidence',
  })
  .refine(
    (b) =>
      b.trigger === 'delivery_acknowledged'
        ? b.projectId === null && b.milestoneId === null
        : b.projectId !== null && b.milestoneId !== null,
    {
      path: ['projectId'],
      message:
        'A delivery acknowledgement names no project or milestone; every other trigger names both',
    },
  );
export type MarkBillableFromDelivery = z.infer<typeof MarkBillableFromDeliverySchema>;
