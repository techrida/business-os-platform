// Project management work (US-209, D-P5-04, D-P5-14), shaped on Plane Community Edition v1.5.1's relational model
// (AGPL-3.0, like this repository): states in five groups, labels, work items ordered by a fractional sort order,
// assignees, relations, cycles and saved views in five layouts. Business OS stays the system of record; these are
// its own tables, not a link to a Plane server. Customers never see work items (US-209).
import { z } from 'zod';

import { P5ExpectedVersionSchema, p5Date, p5DateTime, p5Id } from './common.js';

/** Plane's five state groups. Every project has at least one state in each. */
export const PM_STATE_GROUPS = [
  'backlog',
  'unstarted',
  'started',
  'completed',
  'cancelled',
] as const;
export const PmStateGroupSchema = z.enum(PM_STATE_GROUPS);
export type PmStateGroup = z.infer<typeof PmStateGroupSchema>;

/** The default states a new project gets, one per group, in Plane's order. */
export const DEFAULT_PM_STATES: readonly { name: string; group: PmStateGroup; color: string }[] = [
  { name: 'Backlog', group: 'backlog', color: '#A3A3A3' },
  { name: 'Todo', group: 'unstarted', color: '#3A3A3A' },
  { name: 'In Progress', group: 'started', color: '#F59E0B' },
  { name: 'Done', group: 'completed', color: '#16A34A' },
  { name: 'Cancelled', group: 'cancelled', color: '#DC2626' },
];

export const PM_PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;
export const PmPrioritySchema = z.enum(PM_PRIORITIES);
export type PmPriority = z.infer<typeof PmPrioritySchema>;

/** The five layouts shipped in R2 (D-P5-14). */
export const PM_LAYOUTS = ['kanban', 'list', 'spreadsheet', 'calendar', 'gantt'] as const;
export const PmLayoutSchema = z.enum(PM_LAYOUTS);
export type PmLayout = z.infer<typeof PmLayoutSchema>;

/** Plane's relation kinds between two work items. */
export const PM_RELATION_TYPES = [
  'blocked_by',
  'relates_to',
  'duplicate',
  'start_before',
  'finish_before',
] as const;
export const PmRelationTypeSchema = z.enum(PM_RELATION_TYPES);
export type PmRelationType = z.infer<typeof PmRelationTypeSchema>;

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

/**
 * The fractional sort order of a work item within its group: a finite positive number, so a drop between two items
 * takes their midpoint (`@bos/pm-core`) without renumbering the rest.
 */
export const PmSortOrderSchema = z.number().finite().positive();

export const PmStateDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  name: z.string().min(1).max(100),
  group: PmStateGroupSchema,
  color: hexColor,
  sequence: z.number().finite(),
  isDefault: z.boolean(),
});
export type PmStateDto = z.infer<typeof PmStateDtoSchema>;

export const CreatePmStateBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  group: PmStateGroupSchema,
  color: hexColor,
});
export const UpdatePmStateBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  color: hexColor.optional(),
  sequence: z.number().finite().optional(),
  isDefault: z.literal(true).optional(),
});

export const PmLabelDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  name: z.string().min(1).max(100),
  color: hexColor,
  parentId: p5Id.nullable(),
});
export type PmLabelDto = z.infer<typeof PmLabelDtoSchema>;

export const CreatePmLabelBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  color: hexColor,
  parentId: p5Id.nullable().optional(),
});

export const PmWorkItemDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  /** Per-project sequence, shown as `<project code>-<n>`. */
  sequenceId: z.number().int().min(1),
  name: z.string().min(1).max(500),
  descriptionHtml: z.string(),
  stateId: p5Id,
  priority: PmPrioritySchema,
  startDate: p5Date.nullable(),
  targetDate: p5Date.nullable(),
  sortOrder: PmSortOrderSchema,
  parentId: p5Id.nullable(),
  milestoneId: p5Id.nullable(),
  cycleId: p5Id.nullable(),
  estimateHours: z.string().nullable(),
  assigneeUserIds: z.array(p5Id),
  labelIds: z.array(p5Id),
  completedAt: p5DateTime.nullable(),
  version: z.number().int().min(1),
  updatedAt: p5DateTime,
});
export type PmWorkItemDto = z.infer<typeof PmWorkItemDtoSchema>;

const datesInOrder = (w: {
  startDate?: string | null | undefined;
  targetDate?: string | null | undefined;
}) => w.startDate == null || w.targetDate == null || w.startDate <= w.targetDate;

/**
 * Create a work item. Assignees must be on the project team, and only the Project Manager may set them (US-209); the
 * API checks both.
 */
export const CreatePmWorkItemBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(500),
    descriptionHtml: z.string().max(200000).default(''),
    stateId: p5Id.optional(),
    priority: PmPrioritySchema.default('none'),
    startDate: p5Date.nullable().optional(),
    targetDate: p5Date.nullable().optional(),
    sortOrder: PmSortOrderSchema.optional(),
    parentId: p5Id.nullable().optional(),
    milestoneId: p5Id.nullable().optional(),
    cycleId: p5Id.nullable().optional(),
    estimateHours: z
      .string()
      .regex(/^\d{1,5}(\.\d{1,2})?$/)
      .nullable()
      .optional(),
    assigneeUserIds: z.array(p5Id).max(20).default([]),
    labelIds: z.array(p5Id).max(50).default([]),
  })
  .refine(datesInOrder, {
    path: ['targetDate'],
    message: 'The target date cannot be before the start date',
  });
export type CreatePmWorkItemBody = z.infer<typeof CreatePmWorkItemBodySchema>;

/** Edit a work item: no defaults, so an omitted field is left as it is. */
export const UpdatePmWorkItemBodySchema = z
  .strictObject({
    expectedVersion: P5ExpectedVersionSchema,
    name: z.string().trim().min(1).max(500).optional(),
    descriptionHtml: z.string().max(200000).optional(),
    stateId: p5Id.optional(),
    priority: PmPrioritySchema.optional(),
    startDate: p5Date.nullable().optional(),
    targetDate: p5Date.nullable().optional(),
    sortOrder: PmSortOrderSchema.optional(),
    parentId: p5Id.nullable().optional(),
    milestoneId: p5Id.nullable().optional(),
    cycleId: p5Id.nullable().optional(),
    estimateHours: z
      .string()
      .regex(/^\d{1,5}(\.\d{1,2})?$/)
      .nullable()
      .optional(),
    labelIds: z.array(p5Id).max(50).optional(),
  })
  .refine(datesInOrder, {
    path: ['targetDate'],
    message: 'The target date cannot be before the start date',
  });
export type UpdatePmWorkItemBody = z.infer<typeof UpdatePmWorkItemBodySchema>;

/** Only the Project Manager assigns (`pm.work_item.assign`). */
export const AssignPmWorkItemBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  assigneeUserIds: z.array(p5Id).max(20),
});

/** An assignee moves their own item and comments on it (`pm.work_item.progress`). */
export const PmWorkItemProgressBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  stateId: p5Id.optional(),
  comment: z.string().trim().min(1).max(20000).optional(),
});

const movePmWorkItemTarget = {
  expectedVersion: P5ExpectedVersionSchema,
  stateId: p5Id.optional(),
};

/**
 * Move one item (drag and drop): between two neighbours, where `sortOrder` is their midpoint, or below the last item
 * of the column (`position: 'end'`), which the server places last even when no sort order fits past that item.
 */
export const MovePmWorkItemBodySchema = z.union([
  z.strictObject({ ...movePmWorkItemTarget, sortOrder: PmSortOrderSchema }),
  z.strictObject({ ...movePmWorkItemTarget, position: z.literal('end') }),
]);

export const PmRelationBodySchema = z.strictObject({
  relatedWorkItemId: p5Id,
  relationType: PmRelationTypeSchema,
});

export const PmCycleDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  name: z.string().min(1).max(200),
  startDate: p5Date.nullable(),
  endDate: p5Date.nullable(),
  version: z.number().int().min(1),
});
export type PmCycleDto = z.infer<typeof PmCycleDtoSchema>;

export const CreatePmCycleBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(200),
    startDate: p5Date.nullable().optional(),
    endDate: p5Date.nullable().optional(),
  })
  .refine((c) => c.startDate == null || c.endDate == null || c.startDate <= c.endDate, {
    path: ['endDate'],
    message: 'A cycle cannot end before it starts',
  });

/** A filter of a saved view: Plane's rich filters, kept as an allowlisted map of property to values. */
export const PM_FILTER_PROPERTIES = [
  'state',
  'state_group',
  'priority',
  'assignees',
  'labels',
  'cycle',
  'milestone',
  'start_date',
  'target_date',
] as const;
export const PmFilterPropertySchema = z.enum(PM_FILTER_PROPERTIES);
export const PmViewFiltersSchema = z.partialRecord(
  PmFilterPropertySchema,
  z.array(z.string().min(1).max(100)).max(100),
);

export const PmDisplayFiltersSchema = z.strictObject({
  layout: PmLayoutSchema,
  groupBy: z.enum(['state', 'state_group', 'priority', 'assignees', 'labels', 'cycle']).nullable(),
  orderBy: z.enum([
    'sort_order',
    '-created_at',
    '-updated_at',
    'priority',
    'target_date',
    'start_date',
  ]),
  showSubItems: z.boolean(),
});

export const PmSavedViewDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  name: z.string().min(1).max(200),
  filters: PmViewFiltersSchema,
  displayFilters: PmDisplayFiltersSchema,
  ownerUserId: p5Id,
  shared: z.boolean(),
  version: z.number().int().min(1),
});
export type PmSavedViewDto = z.infer<typeof PmSavedViewDtoSchema>;

export const CreatePmSavedViewBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  filters: PmViewFiltersSchema.default({}),
  displayFilters: PmDisplayFiltersSchema,
  shared: z.boolean().default(false),
});
