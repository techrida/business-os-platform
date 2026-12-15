// Stock issue contracts (P7 unit S30; names/supply/api.md 3.15).
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import { NonNegativeDecimalString, QuantityString } from '../quotations.js';
import { CatalogItemTrackingSchema } from './catalogue.js';
import { StockQuantityString } from './stock.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const ver = { expectedVersion: z.number().int().min(1) };

export const STOCK_ISSUE_PURPOSES = ['project', 'internal_use', 'fixed_asset'] as const;
export const StockIssuePurposeSchema = z.enum(STOCK_ISSUE_PURPOSES);
export type StockIssuePurpose = z.infer<typeof StockIssuePurposeSchema>;

export const STOCK_ISSUE_STATUSES = ['draft', 'posted', 'discarded'] as const;
export const StockIssueStatusSchema = z.enum(STOCK_ISSUE_STATUSES);
export type StockIssueStatus = z.infer<typeof StockIssueStatusSchema>;

/** names/supply/tables.md 8.7. An undo posts a new issue; the original stays posted. */
export const STOCK_ISSUE_TRANSITIONS: Readonly<
  Record<StockIssueStatus, readonly StockIssueStatus[]>
> = {
  draft: ['posted', 'discarded'],
  posted: [],
  discarded: [],
};
export function canTransitionStockIssue(from: StockIssueStatus, to: StockIssueStatus): boolean {
  return STOCK_ISSUE_TRANSITIONS[from].includes(to);
}

export const StockIssueLineBodySchema = z.strictObject({
  itemId: z.guid(),
  locationId: z.guid(),
  batchId: z.guid().optional(),
  quantity: QuantityString,
  serialIds: z.array(z.guid()).max(1000).optional(),
});
export type StockIssueLineBody = z.infer<typeof StockIssueLineBodySchema>;

const issueFields = {
  purpose: StockIssuePurposeSchema,
  projectId: z.guid().optional(),
  costCenterId: z.guid().optional(),
  departmentId: z.guid(),
  warehouseId: z.guid(),
  reason: text(500).optional(),
  lines: z.array(StockIssueLineBodySchema).min(1).max(200),
};

export const CreateStockIssueBodySchema = z
  .strictObject(issueFields)
  .refine((b) => b.purpose !== 'project' || b.projectId !== undefined, {
    message: 'A project issue names its project',
    path: ['projectId'],
  });
export type CreateStockIssueBody = z.infer<typeof CreateStockIssueBodySchema>;

export const UpdateStockIssueBodySchema = z.strictObject({
  purpose: StockIssuePurposeSchema.optional(),
  projectId: z.guid().nullable().optional(),
  costCenterId: z.guid().nullable().optional(),
  departmentId: z.guid().optional(),
  warehouseId: z.guid().optional(),
  reason: text(500).nullable().optional(),
  lines: z.array(StockIssueLineBodySchema).min(1).max(200).optional(),
  ...ver,
});
export type UpdateStockIssueBody = z.infer<typeof UpdateStockIssueBodySchema>;

export const PostStockIssueBodySchema = z.strictObject({ occurredOn: z.iso.date(), ...ver });
export type PostStockIssueBody = z.infer<typeof PostStockIssueBodySchema>;

export const StockIssueVersionBodySchema = z.strictObject({ ...ver });
export type StockIssueVersionBody = z.infer<typeof StockIssueVersionBodySchema>;

export const ReverseStockIssueBodySchema = z.strictObject({
  reason: text(500),
  occurredOn: z.iso.date(),
  lines: z
    .array(
      z.strictObject({
        issueLineId: z.guid(),
        quantity: QuantityString,
        serialIds: z.array(z.guid()).max(1000).optional(),
      }),
    )
    .min(1)
    .max(200),
});
export type ReverseStockIssueBody = z.infer<typeof ReverseStockIssueBodySchema>;

export const ListStockIssuesQuerySchema = z.strictObject({
  q: searchParam,
  status: multi(StockIssueStatusSchema),
  purpose: multi(StockIssuePurposeSchema),
  projectId: z.guid().optional(),
  ...limitOffset(),
});
export type ListStockIssuesQuery = z.infer<typeof ListStockIssuesQuerySchema>;

export const StockIssueListItemSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  purpose: StockIssuePurposeSchema,
  projectId: z.guid().nullable(),
  projectName: z.string().nullable(),
  departmentName: z.string(),
  warehouseCode: z.string(),
  status: StockIssueStatusSchema,
  occurredOn: z.iso.date().nullable(),
  isReversal: z.boolean(),
  lineCount: z.number().int(),
});
export type StockIssueListItem = z.infer<typeof StockIssueListItemSchema>;

export const StockIssueLineViewSchema = z.strictObject({
  id: z.guid(),
  lineNo: z.number().int(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  tracking: CatalogItemTrackingSchema,
  unitCode: z.string(),
  locationId: z.guid(),
  locationCode: z.string(),
  batchId: z.guid().nullable(),
  batchNo: z.string().nullable(),
  quantity: QuantityString,
  reversedQuantity: StockQuantityString,
  costNpr: NonNegativeDecimalString.nullable().optional(),
  serials: z.array(z.strictObject({ id: z.guid(), serialNo: z.string() })),
});
export type StockIssueLineView = z.infer<typeof StockIssueLineViewSchema>;

export const StockIssueViewSchema = StockIssueListItemSchema.omit({ lineCount: true }).extend({
  costCenterId: z.guid().nullable(),
  departmentId: z.guid(),
  warehouseId: z.guid(),
  reversesIssueId: z.guid().nullable(),
  reversesIssueNumber: z.string().nullable(),
  reason: z.string().nullable(),
  postedAt: z.string().nullable(),
  version: z.number().int(),
  lines: z.array(StockIssueLineViewSchema),
  can: z.strictObject({
    edit: z.boolean(),
    post: z.boolean(),
    discard: z.boolean(),
    reverse: z.boolean(),
  }),
});
export type StockIssueView = z.infer<typeof StockIssueViewSchema>;

/** Projects an issue may name: open projects of the entity (section 8c). */
export const ListIssueProjectsQuerySchema = z.strictObject({ q: searchParam });
export type ListIssueProjectsQuery = z.infer<typeof ListIssueProjectsQuerySchema>;

export const IssueProjectOptionSchema = z.strictObject({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
  status: z.string(),
});
export type IssueProjectOption = z.infer<typeof IssueProjectOptionSchema>;
