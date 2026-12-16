// Stock count contracts (P7 unit S33). Routes in names/supply/api.md 2.9.
import { z } from 'zod';

import { DocumentVersionStatusSchema } from '../documents.js';
import { limitOffset, multi, searchParam } from '../list-query.js';
import { DecimalString } from '../money.js';
import { CatalogItemTrackingSchema } from './catalogue.js';
import { SerialNoSchema } from './serials.js';
import { SignedQuantityString, StockQuantityString } from './stock.js';

export const STOCK_COUNT_STATUSES = [
  'draft',
  'counting',
  'submitted',
  'adjusting',
  'closed',
  'cancelled',
] as const;
export const StockCountStatusSchema = z.enum(STOCK_COUNT_STATUSES);
export type StockCountStatus = z.infer<typeof StockCountStatusSchema>;

export const STOCK_COUNT_SCOPE_KINDS = ['all', 'locations', 'categories'] as const;

export const STOCK_COUNT_TRANSITIONS: Readonly<
  Record<StockCountStatus, readonly StockCountStatus[]>
> = {
  draft: ['counting', 'cancelled'],
  counting: ['submitted', 'cancelled'],
  submitted: ['closed', 'adjusting'],
  adjusting: ['closed'],
  closed: [],
  cancelled: [],
};
export function canTransitionStockCount(from: StockCountStatus, to: StockCountStatus): boolean {
  return STOCK_COUNT_TRANSITIONS[from].includes(to);
}

export const STOCK_COUNT_STATUS_LABEL: Readonly<Record<StockCountStatus, string>> = {
  draft: 'Draft',
  counting: 'Counting',
  submitted: 'Submitted',
  adjusting: 'Adjustment waiting',
  closed: 'Closed',
  cancelled: 'Cancelled',
};
export const STOCK_COUNT_SCOPE_LABEL: Readonly<
  Record<(typeof STOCK_COUNT_SCOPE_KINDS)[number], string>
> = {
  all: 'Everything',
  locations: 'Chosen locations',
  categories: 'Chosen categories',
};

export const StockCountScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('locations'), locationIds: z.array(z.guid()).min(1).max(200) }),
  z.strictObject({ kind: z.literal('categories'), categoryIds: z.array(z.guid()).min(1).max(200) }),
]);
export type StockCountScope = z.infer<typeof StockCountScopeSchema>;

export const CreateStockCountBodySchema = z.strictObject({
  warehouseId: z.guid(),
  scope: StockCountScopeSchema,
  blind: z.boolean(),
});
export type CreateStockCountBody = z.infer<typeof CreateStockCountBodySchema>;

export const StockCountVersionBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
});
export type StockCountVersionBody = z.infer<typeof StockCountVersionBodySchema>;

export const PutStockCountLinesBodySchema = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        lineId: z.guid(),
        countedQuantity: StockQuantityString,
        serialNos: z.array(SerialNoSchema).max(1000).optional(),
      }),
    )
    .min(1)
    .max(500),
});
export type PutStockCountLinesBody = z.infer<typeof PutStockCountLinesBodySchema>;

export const ListStockCountsQuerySchema = z.strictObject({
  q: searchParam,
  status: multi(StockCountStatusSchema),
  warehouseId: multi(z.guid()),
  ...limitOffset(),
});
export type ListStockCountsQuery = z.infer<typeof ListStockCountsQuerySchema>;

export const StockCountListItemSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  warehouseCode: z.string(),
  scopeKind: z.enum(STOCK_COUNT_SCOPE_KINDS),
  blind: z.boolean(),
  status: StockCountStatusSchema,
  lineCount: z.number().int(),
  countedLineCount: z.number().int(),
  startedAt: z.string().nullable(),
  submittedAt: z.string().nullable(),
});
export type StockCountListItem = z.infer<typeof StockCountListItemSchema>;

export const StockCountLineViewSchema = z.strictObject({
  id: z.guid(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  tracking: CatalogItemTrackingSchema,
  unitCode: z.string(),
  locationId: z.guid(),
  locationCode: z.string(),
  batchId: z.guid().nullable(),
  batchNo: z.string().nullable(),
  countedQuantity: StockQuantityString.nullable(),
  countedByName: z.string().nullable(),
  serialNos: z.array(z.string()),
  systemQuantity: StockQuantityString.nullable().optional(),
  varianceQuantity: SignedQuantityString.nullable().optional(),
  varianceValueNpr: DecimalString.nullable().optional(),
  missingSerialNos: z.array(z.string()).optional(),
  unexpectedSerialNos: z.array(z.string()).optional(),
});
export type StockCountLineView = z.infer<typeof StockCountLineViewSchema>;

export const StockCountViewSchema = StockCountListItemSchema.extend({
  warehouseId: z.guid(),
  scope: StockCountScopeSchema,
  adjustmentId: z.guid().nullable(),
  adjustmentNumber: z.string().nullable(),
  version: z.number().int(),
  variance: z
    .strictObject({
      quantity: SignedQuantityString,
      valueNpr: DecimalString.optional(),
      percent: z.string(),
    })
    .nullable(),
  files: z.array(
    z.strictObject({
      documentId: z.guid(),
      filename: z.string(),
      scanStatus: DocumentVersionStatusSchema,
    }),
  ),
  lines: z.array(StockCountLineViewSchema),
  can: z.strictObject({
    start: z.boolean(),
    enter: z.boolean(),
    submit: z.boolean(),
    review: z.boolean(),
    cancel: z.boolean(),
    attach: z.boolean(),
  }),
});
export type StockCountView = z.infer<typeof StockCountViewSchema>;
