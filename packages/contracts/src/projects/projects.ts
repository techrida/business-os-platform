// Projects (US-206, US-207, US-216): the lifecycle, the closure checklist, creating a project (D-P5-01), activating
// it (D-P5-10), putting it on hold, waiting on the customer, UAT, cancelling it through an approval and handing it
// to another Project Manager (D-P5-15).
import { z } from 'zod';

import { limitOffset, multi, searchParam, sortParams } from '../list-query.js';
import { CurrencySchema, DecimalString } from '../money.js';
import type { SupplyType } from '../sales-classification.js';
import { P5ExpectedVersionSchema, P5ReasonSchema, p5Date, p5DateTime, p5Id } from './common.js';

import { PROJECT_STATUSES } from '../constants/projects-projects.js';
export { PROJECT_STATUSES } from '../constants/projects-projects.js';

export const ProjectStatusSchema = z.enum(PROJECT_STATUSES);
export type ProjectStatus = z.infer<typeof ProjectStatusSchema>;

/**
 * The moves the lifecycle allows, from each status. Completed and Cancelled allow none.
 *
 * Cancelled is reached only through an approved `project_cancellation` request, never by a direct write. Completed is
 * reached only from UAT, through the closure checklist (D-P5-02); Active can no longer complete directly.
 */
export const PROJECT_STATUS_TRANSITIONS: Readonly<Record<ProjectStatus, readonly ProjectStatus[]>> =
  {
    draft: ['planned', 'cancelled'],
    planned: ['active', 'on_hold', 'cancelled'],
    active: ['on_hold', 'awaiting_customer', 'uat', 'cancelled'],
    on_hold: ['active', 'cancelled'],
    awaiting_customer: ['active', 'cancelled'],
    uat: ['active', 'completed'],
    completed: [],
    cancelled: [],
  };

export function canMoveProject(from: ProjectStatus, to: ProjectStatus): boolean {
  return PROJECT_STATUS_TRANSITIONS[from].includes(to);
}

/** How the project began (D-P5-01): from an accepted handover, or by hand as the audited fallback. */
export const PROJECT_ORIGINS = ['handover', 'manual'] as const;
export const ProjectOriginSchema = z.enum(PROJECT_ORIGINS);
export type ProjectOrigin = z.infer<typeof ProjectOriginSchema>;

/** The project types agreed for R2 (US-207). */
export const PROJECT_TYPES = ['service', 'hardware', 'software', 'mixed'] as const;
export const ProjectTypeSchema = z.enum(PROJECT_TYPES);
export type ProjectType = z.infer<typeof ProjectTypeSchema>;

/** The optional business category of a project (US-207, C29). Not the project type. */
export const PROJECT_BUSINESS_CATEGORIES = [
  'custom_software',
  'website',
  'mobile_app',
  'erp',
  'ai_automation',
  'consulting',
  'support_amc',
  'hardware_supply',
] as const;
export const ProjectBusinessCategorySchema = z.enum(PROJECT_BUSINESS_CATEGORIES);
export type ProjectBusinessCategory = z.infer<typeof ProjectBusinessCategorySchema>;

/** The type a project made from a handover starts with, from its sales order's supply type (C29). */
export const PROJECT_TYPE_BY_SUPPLY: Readonly<Record<SupplyType, ProjectType>> = {
  goods: 'hardware',
  service: 'service',
  mixed: 'mixed',
};

/**
 * D-P5-02: the five closure checklist items. Completion is refused until every item is done, or (the UAT sign-off
 * only, WAIVABLE_CLOSURE_ITEMS) waived through an approved waiver (US-216).
 */
export const CLOSURE_CHECKLIST_ITEMS = [
  'deliverables_accepted',
  'uat_signed_off',
  'billing_complete',
  'support_handover',
  'profitability_reviewed',
] as const;
export const ClosureChecklistItemSchema = z.enum(CLOSURE_CHECKLIST_ITEMS);
export type ClosureChecklistItem = z.infer<typeof ClosureChecklistItemSchema>;

/**
 * The closure items an approved waiver may stand in for. D-P5-12 provides one waiver, the `uat_waiver` of open critical
 * UAT findings, so only the UAT sign-off item can be waived; the database refuses any other
 * (project_closure_checklists_waivable_check).
 */
export const WAIVABLE_CLOSURE_ITEMS = [
  'uat_signed_off',
] as const satisfies readonly ClosureChecklistItem[];

export const CLOSURE_ITEM_STATES = ['open', 'done', 'waived'] as const;
export const ClosureItemStateSchema = z.enum(CLOSURE_ITEM_STATES);
export type ClosureItemState = z.infer<typeof ClosureItemStateSchema>;

export const ClosureChecklistEntrySchema = z.strictObject({
  item: ClosureChecklistItemSchema,
  state: ClosureItemStateSchema,
  /** The approved waiver request when `state` is `waived`; otherwise null. */
  waiverApprovalRequestId: p5Id.nullable(),
  note: z.string().max(2000).nullable(),
  completedAt: p5DateTime.nullable(),
  completedByUserId: p5Id.nullable(),
});
export type ClosureChecklistEntry = z.infer<typeof ClosureChecklistEntrySchema>;

/** The checklist, one entry per item, in the fixed order. */
export const ClosureChecklistSchema = z
  .array(ClosureChecklistEntrySchema)
  .length(CLOSURE_CHECKLIST_ITEMS.length)
  .refine(
    (entries) => CLOSURE_CHECKLIST_ITEMS.every((item, i) => entries[i]?.item === item),
    'The closure checklist lists each of the five items once, in order',
  )
  .refine(
    (entries) =>
      entries.every((e) => (e.state === 'waived') === (e.waiverApprovalRequestId !== null)),
    'A waived item names its approved waiver, and only a waived item does',
  )
  .refine(
    (entries) =>
      entries.every(
        (e) => e.state !== 'waived' || WAIVABLE_CLOSURE_ITEMS.some((item) => item === e.item),
      ),
    'Only the UAT sign-off item can be waived (D-P5-12); the others are done',
  );
export type ClosureChecklist = z.infer<typeof ClosureChecklistSchema>;

/**
 * Whether every closure item is done, or waived where a waiver is allowed (WAIVABLE_CLOSURE_ITEMS, D-P5-12), so the
 * project may move to Completed (D-P5-02). A waived item that cannot be waived does not count, as the database and
 * ClosureChecklistSchema refuse it.
 */
export function closureComplete(checklist: readonly ClosureChecklistEntry[]): boolean {
  return (
    CLOSURE_CHECKLIST_ITEMS.every((item) => checklist.some((e) => e.item === item)) &&
    checklist.every(
      (e) =>
        e.state === 'done' ||
        (e.state === 'waived' && WAIVABLE_CLOSURE_ITEMS.some((item) => item === e.item)),
    )
  );
}

/** A team member of a project. Only team members can be given work items (US-209). */
export const ProjectTeamMemberSchema = z.strictObject({
  userId: p5Id,
  projectRole: z.string().trim().min(1).max(80),
  joinedOn: p5Date,
});
export type ProjectTeamMember = z.infer<typeof ProjectTeamMemberSchema>;

/** A project as staff read it. Cost and margin are present only for a caller holding `project.cost.read`. */
export const ProjectDtoSchema = z.strictObject({
  id: p5Id,
  code: z.string().min(1),
  name: z.string().min(1),
  status: ProjectStatusSchema,
  origin: ProjectOriginSchema,
  type: ProjectTypeSchema,
  businessCategory: ProjectBusinessCategorySchema.nullable(),
  /** Null for an internal manual project. */
  customerPartyId: p5Id.nullable(),
  customerContactId: p5Id.nullable(),
  salesOrderId: p5Id.nullable(),
  quotationId: p5Id.nullable(),
  handoverId: p5Id.nullable(),
  projectManagerUserId: p5Id,
  departmentId: p5Id.nullable(),
  scope: z.string(),
  plannedStart: p5Date.nullable(),
  plannedEnd: p5Date.nullable(),
  contractValue: DecimalString,
  currency: CurrencySchema,
  contractValueNpr: DecimalString,
  /** Present only with `project.cost.read`. */
  budgetCostNpr: DecimalString.optional(),
  actualCostNpr: DecimalString.optional(),
  marginPct: z.string().optional(),
  /** Set when Management approved the baseline budget; the PM may activate only after it (D-P5-10). */
  baselineBudgetApprovedAt: p5DateTime.nullable(),
  /** Starts at 1; bumped when an approved change request changes the plan. */
  planVersion: z.number().int().min(1),
  /** Set when an approved `project_cancellation` request cancelled the project; otherwise null. */
  cancelledAt: p5DateTime.nullable(),
  cancelReason: z.string().nullable(),
  team: z.array(ProjectTeamMemberSchema),
  closure: ClosureChecklistSchema,
  version: z.number().int().min(1),
  createdAt: p5DateTime,
  updatedAt: p5DateTime,
});
export type ProjectDto = z.infer<typeof ProjectDtoSchema>;

export const PROJECT_SORT_KEYS = [
  'code',
  'name',
  'status',
  'type',
  'customer',
  'plannedStart',
  'plannedEnd',
  'contractValue',
  'created',
  'updated',
] as const;
export type ProjectSortKey = (typeof PROJECT_SORT_KEYS)[number];

/** GET /v1/projects. Status accepts a single, repeated, or comma-separated list. */
export const ListProjectsQuerySchema = z.strictObject({
  status: z
    .preprocess(
      (value) =>
        Array.isArray(value)
          ? value.flatMap((part: unknown) => (typeof part === 'string' ? part.split(',') : [part]))
          : typeof value === 'string'
            ? value.split(',')
            : value,
      multi(ProjectStatusSchema),
    )
    .optional(),
  projectManagerUserId: p5Id.optional(),
  customerPartyId: p5Id.optional(),
  q: searchParam,
  ...sortParams(PROJECT_SORT_KEYS),
  ...limitOffset(),
});
export type ListProjectsQuery = z.infer<typeof ListProjectsQuerySchema>;

/** Bare response array; X-Total-Count carries the total number of visible matches. */
export const ProjectListResponseSchema = z.array(ProjectDtoSchema);
export type ProjectListResponse = z.infer<typeof ProjectListResponseSchema>;

/**
 * D-P5-01 fallback: Founder, Management or PMO create a project by hand when no accepted handover exists.
 * The description becomes the project scope and audit reason; older clients may still send reason.
 */
export const CreateManualProjectBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(200),
    type: ProjectTypeSchema,
    businessCategory: ProjectBusinessCategorySchema.nullable().optional(),
    customerPartyId: z.union([p5Id, z.literal('').transform(() => null)]).nullish(),
    customerContactId: p5Id.nullable().optional(),
    salesOrderId: p5Id.nullable().optional(),
    projectManagerUserId: p5Id,
    description: P5ReasonSchema.optional(),
    reason: P5ReasonSchema.optional(),
  })
  .refine((body) => body.description !== undefined || body.reason !== undefined, {
    path: ['description'],
    message: 'Enter a description',
  });
export type CreateManualProjectBody = z.infer<typeof CreateManualProjectBodySchema>;

/** Plan a draft project (US-207). Every field is optional; an omitted field is left as it is. */
export const UpdateProjectPlanBodySchema = z
  .strictObject({
    expectedVersion: P5ExpectedVersionSchema,
    name: z.string().trim().min(1).max(200).optional(),
    scope: z.string().max(20000).optional(),
    plannedStart: p5Date.nullable().optional(),
    plannedEnd: p5Date.nullable().optional(),
    team: z.array(ProjectTeamMemberSchema).optional(),
    /** Changes only while the project is Draft or Planned (409 project_type_locked after). */
    type: ProjectTypeSchema.optional(),
    /** null clears the category. */
    businessCategory: ProjectBusinessCategorySchema.nullable().optional(),
  })
  .refine(
    (b) =>
      b.plannedStart === undefined ||
      b.plannedEnd === undefined ||
      b.plannedStart === null ||
      b.plannedEnd === null ||
      b.plannedStart <= b.plannedEnd,
    { path: ['plannedEnd'], message: 'The planned end cannot be before the planned start' },
  )
  .refine((b) => new Set((b.team ?? []).map((m) => m.userId)).size === (b.team ?? []).length, {
    path: ['team'],
    message: 'A person is on the team once',
  });
export type UpdateProjectPlanBody = z.infer<typeof UpdateProjectPlanBodySchema>;

/** Draft -> Planned: the plan is complete. */
export const MarkProjectPlannedBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});

/**
 * Planned -> Active (D-P5-10): the Project Manager activates, and only after Management approved the baseline
 * budget. The API checks both; this body carries only the version.
 */
export const ActivateProjectBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});

/** Planned or Active -> On Hold. A hold needs a reason. */
export const HoldProjectBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  reason: P5ReasonSchema,
});
/** On Hold -> Active. */
export const ResumeProjectBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});

/** Active -> Awaiting Customer: work waits on the customer. The reason says what for. */
export const AwaitCustomerBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  reason: P5ReasonSchema,
});
export type AwaitCustomerBody = z.infer<typeof AwaitCustomerBodySchema>;

/** Awaiting Customer -> Active. */
export const ResumeFromCustomerBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});
export type ResumeFromCustomerBody = z.infer<typeof ResumeFromCustomerBodySchema>;

/** Active -> UAT: the delivery is ready for the customer's acceptance testing. */
export const MoveProjectToUatBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});
export type MoveProjectToUatBody = z.infer<typeof MoveProjectToUatBodySchema>;

/** UAT -> Active: testing sent the work back. A revert needs a reason. */
export const RevertProjectFromUatBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  reason: P5ReasonSchema,
});
export type RevertProjectFromUatBody = z.infer<typeof RevertProjectFromUatBodySchema>;

/**
 * Ask to cancel the project (Draft, Planned, Active, On Hold or Awaiting Customer). This opens a
 * `project_cancellation` approval request; the project becomes Cancelled only when that request is approved.
 */
export const RequestProjectCancellationBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  reason: P5ReasonSchema,
});
export type RequestProjectCancellationBody = z.infer<typeof RequestProjectCancellationBodySchema>;

/** D-P5-15: PMO or Management hand the project to another Project Manager, with a reason. */
export const ReassignProjectManagerBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  projectManagerUserId: p5Id,
  reason: P5ReasonSchema,
});
export type ReassignProjectManagerBody = z.infer<typeof ReassignProjectManagerBodySchema>;

/** Mark one closure item done (US-216). Waiving goes through the UAT waiver workflow instead. */
export const CompleteClosureItemBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  item: ClosureChecklistItemSchema,
  note: z.string().max(2000).optional(),
});

/** UAT -> Completed: refused unless the closure checklist is complete (D-P5-02). */
export const CompleteProjectBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});
