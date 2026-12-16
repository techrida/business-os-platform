// Stock adjustment contracts (P7 unit S32). Routes in names/supply/api.md 2.8.
import { z } from 'zod';

import { DocumentVersionStatusSchema } from '../documents.js';
import { limitOffset, multi, searchParam } from '../list-query.js';
import { DecimalString } from '../money.js';
import { NonNegativeDecimalString } from '../quotations.js';
import { CatalogItemTrackingSchema } from './catalogue.js';
import { SerialNoSchema } from './serials.js';
import { SignedQuantityString } from './stock.js';

const text = (max: number) => z.string().trim().min(1).max(max);

export const STOCK_ADJUSTMENT_DOCUMENT_TYPE = 'stock_adjustment';

export const STOCK_ADJUSTMENT_REASON_CODES = [
  'damage',
  'loss',
  'found',
  'count_variance',
  'opening_balance',
  'scrap',
  'correction',
  'landed_cost',
] as const;
export const StockAdjustmentReasonCodeSchema = z.enum(STOCK_ADJUSTMENT_REASON_CODES);
export type StockAdjustmentReasonCode = z.infer<typeof StockAdjustmentReasonCodeSchema>;

export const STOCK_ADJUSTMENT_SOURCES = [
  'manual',
  'count',
  'return',
  'import',
  'activation',
] as const;
export const StockAdjustmentSourceSchema = z.enum(STOCK_ADJUSTMENT_SOURCES);
export type StockAdjustmentSource = z.infer<typeof StockAdjustmentSourceSchema>;

export const STOCK_ADJUSTMENT_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
  'discarded',
] as const;
export const StockAdjustmentStatusSchema = z.enum(STOCK_ADJUSTMENT_STATUSES);
export type StockAdjustmentStatus = z.infer<typeof StockAdjustmentStatusSchema>;

export const STOCK_OPENING_CASES = [
  'billed_expensed',
  'billed_before_books',
  'unbilled',
  'unbilled_used',
] as const;
export const StockOpeningCaseSchema = z.enum(STOCK_OPENING_CASES);
export type StockOpeningCase = z.infer<typeof StockOpeningCaseSchema>;

export const STOCK_ADJUSTMENT_REASON_LABEL: Readonly<Record<StockAdjustmentReasonCode, string>> = {
  damage: 'Damage',
  loss: 'Loss',
  found: 'Found',
  count_variance: 'Count variance',
  opening_balance: 'Opening balance',
  scrap: 'Scrap',
  correction: 'Correction',
  landed_cost: 'Landed cost',
};

export const STOCK_ADJUSTMENT_SOURCE_LABEL: Readonly<Record<StockAdjustmentSource, string>> = {
  manual: 'Entered by hand',
  count: 'Stock count',
  return: 'Customer return',
  import: 'Opening stock import',
  activation: 'Stock valuation start',
};

/** names/supply/tables.md 8.3. */
export const STOCK_ADJUSTMENT_TRANSITIONS: Readonly<
  Record<StockAdjustmentStatus, readonly StockAdjustmentStatus[]>
> = {
  draft: ['pending_approval', 'discarded'],
  pending_approval: ['approved', 'draft', 'rejected'],
  approved: [],
  rejected: [],
  discarded: [],
};

export function canTransitionStockAdjustment(
  from: StockAdjustmentStatus,
  to: StockAdjustmentStatus,
): boolean {
  return STOCK_ADJUSTMENT_TRANSITIONS[from].includes(to);
}

export const StockAdjustmentLineBodySchema = z.strictObject({
  itemId: z.guid(),
  locationId: z.guid().optional(),
  batchId: z.guid().optional(),
  batchNo: text(100).optional(),
  expiryOn: z.iso.date().optional(),
  quantityDelta: SignedQuantityString,
  unitValueNpr: NonNegativeDecimalString.optional(),
  valueNpr: DecimalString.optional(),
  openingCase: StockOpeningCaseSchema.optional(),
  expenseAccountId: z.guid().optional(),
  serialNos: z.array(SerialNoSchema).max(1000).optional(),
});
export type StockAdjustmentLineBody = z.infer<typeof StockAdjustmentLineBodySchema>;

export const CreateStockAdjustmentBodySchema = z.strictObject({
  reasonCode: StockAdjustmentReasonCodeSchema,
  warehouseId: z.guid(),
  note: text(1000).optional(),
  occurredOn: z.iso.date().optional(),
  lines: z.array(StockAdjustmentLineBodySchema).min(1).max(500),
});
export type CreateStockAdjustmentBody = z.infer<typeof CreateStockAdjustmentBodySchema>;

export const UpdateStockAdjustmentBodySchema = z.strictObject({
  reasonCode: StockAdjustmentReasonCodeSchema.optional(),
  warehouseId: z.guid().optional(),
  note: text(1000).optional(),
  occurredOn: z.iso.date().optional(),
  lines: z.array(StockAdjustmentLineBodySchema).min(1).max(500).optional(),
  expectedVersion: z.number().int().min(1),
});
export type UpdateStockAdjustmentBody = z.infer<typeof UpdateStockAdjustmentBodySchema>;

export const StockAdjustmentVersionBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
});
export type StockAdjustmentVersionBody = z.infer<typeof StockAdjustmentVersionBodySchema>;

export const LinkStockAdjustmentFileBodySchema = z.strictObject({ documentId: z.guid() });
export type LinkStockAdjustmentFileBody = z.infer<typeof LinkStockAdjustmentFileBodySchema>;

export const ListStockAdjustmentsQuerySchema = z.strictObject({
  q: searchParam,
  status: multi(StockAdjustmentStatusSchema),
  reasonCode: multi(StockAdjustmentReasonCodeSchema),
  source: multi(StockAdjustmentSourceSchema),
  warehouseId: multi(z.guid()),
  ...limitOffset(),
});
export type ListStockAdjustmentsQuery = z.infer<typeof ListStockAdjustmentsQuerySchema>;

export const StockAdjustmentListItemSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  reasonCode: StockAdjustmentReasonCodeSchema,
  source: StockAdjustmentSourceSchema,
  warehouseCode: z.string(),
  status: StockAdjustmentStatusSchema,
  requestedByName: z.string(),
  occurredOn: z.iso.date().nullable(),
  totalValueNpr: NonNegativeDecimalString.optional(),
  lineCount: z.number().int(),
});
export type StockAdjustmentListItem = z.infer<typeof StockAdjustmentListItemSchema>;

export const StockAdjustmentLineViewSchema = z.strictObject({
  id: z.guid(),
  lineNo: z.number().int(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  tracking: CatalogItemTrackingSchema,
  unitCode: z.string(),
  locationId: z.guid().nullable(),
  locationCode: z.string().nullable(),
  batchId: z.guid().nullable(),
  batchNo: z.string().nullable(),
  quantityDelta: SignedQuantityString,
  unitValueNpr: NonNegativeDecimalString.nullable().optional(),
  valueNpr: DecimalString.optional(),
  openingCase: StockOpeningCaseSchema.nullable(),
  expenseAccountId: z.guid().nullable(),
  serialNos: z.array(z.string()),
});
export type StockAdjustmentLineView = z.infer<typeof StockAdjustmentLineViewSchema>;

export const StockAdjustmentViewSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  reasonCode: StockAdjustmentReasonCodeSchema,
  source: StockAdjustmentSourceSchema,
  warehouseCode: z.string(),
  status: StockAdjustmentStatusSchema,
  requestedByName: z.string(),
  occurredOn: z.iso.date().nullable(),
  totalValueNpr: NonNegativeDecimalString.optional(),
  sourceId: z.guid().nullable(),
  warehouseId: z.guid(),
  note: z.string().nullable(),
  requestedBy: z.guid(),
  approvalRequestId: z.guid().nullable(),
  needsManagement: z.boolean(),
  submittedAt: z.string().nullable(),
  decidedAt: z.string().nullable(),
  version: z.number().int(),
  files: z.array(
    z.strictObject({
      documentId: z.guid(),
      filename: z.string(),
      scanStatus: DocumentVersionStatusSchema,
    }),
  ),
  lines: z.array(StockAdjustmentLineViewSchema),
  can: z.strictObject({ edit: z.boolean(), submit: z.boolean(), discard: z.boolean() }),
});
export type StockAdjustmentView = z.infer<typeof StockAdjustmentViewSchema>;

/** NEW (this unit, not in the ledger): the legacy receipt serials the opening-balance form offers (section 15). */
export const ListLegacySerialsQuerySchema = z.strictObject({
  q: searchParam,
  ...limitOffset(),
});
export type ListLegacySerialsQuery = z.infer<typeof ListLegacySerialsQuerySchema>;

export const LegacySerialViewSchema = z.strictObject({
  serialNo: z.string(),
  receiptNumber: z.string().nullable(),
  receivedAt: z.iso.date(),
  description: z.string(),
  /** The same serial number (any case) is on more than one receipt line. */
  duplicate: z.boolean(),
  /** A unit with this serial number (any case) is already in the stock serial register. */
  inRegister: z.boolean(),
});
export type LegacySerialView = z.infer<typeof LegacySerialViewSchema>;
