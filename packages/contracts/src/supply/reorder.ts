// Reorder rule and alert contracts (P7 unit S36). Routes in names/supply/api.md 2.10.
import { z } from 'zod';

import { limitOffset, multi, searchParam } from '../list-query.js';
import { CurrencySchema } from '../money.js';
import { PrRequestTypeSchema } from '../procurement.js';
import { NonNegativeDecimalString, QuantityString } from '../quotations.js';
import { StockQuantityString } from './stock.js';

const text = (max: number) => z.string().trim().min(1).max(max);

export const REORDER_ALERT_RESOLVED_REASONS = ['restocked', 'rule_off'] as const;
export const ReorderAlertResolvedReasonSchema = z.enum(REORDER_ALERT_RESOLVED_REASONS);
export type ReorderAlertResolvedReason = z.infer<typeof ReorderAlertResolvedReasonSchema>;

export const PutReorderRuleBodySchema = z.strictObject({
  itemId: z.guid(),
  warehouseId: z.guid(),
  minQuantity: StockQuantityString,
  reorderQuantity: QuantityString,
  preferredVendorId: z.guid().nullable().optional(),
  active: z.boolean(),
  /** Absent creates the rule; present edits it. */
  expectedVersion: z.number().int().min(1).optional(),
});
export type PutReorderRuleBody = z.infer<typeof PutReorderRuleBodySchema>;

export const ListReorderRulesQuerySchema = z.strictObject({
  q: searchParam,
  warehouseId: multi(z.guid()),
  /** The item page's panel lists one item's rules. */
  itemId: z.guid().optional(),
  active: z.enum(['true', 'false']).optional(),
  ...limitOffset(),
});
export type ListReorderRulesQuery = z.infer<typeof ListReorderRulesQuerySchema>;

export const ReorderRuleViewSchema = z.strictObject({
  id: z.guid(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  unitCode: z.string(),
  warehouseId: z.guid(),
  warehouseCode: z.string(),
  minQuantity: StockQuantityString,
  reorderQuantity: QuantityString,
  preferredVendorId: z.guid().nullable(),
  preferredVendorName: z.string().nullable(),
  active: z.boolean(),
  available: StockQuantityString,
  onOrder: StockQuantityString,
  version: z.number().int(),
});
export type ReorderRuleView = z.infer<typeof ReorderRuleViewSchema>;

export const ListReorderAlertsQuerySchema = z.strictObject({
  /** Absent means open. */
  state: z.enum(['open', 'resolved']).optional(),
  warehouseId: multi(z.guid()),
  ...limitOffset(),
});
export type ListReorderAlertsQuery = z.infer<typeof ListReorderAlertsQuerySchema>;

export const ReorderAlertViewSchema = z.strictObject({
  id: z.guid(),
  ruleId: z.guid(),
  itemId: z.guid(),
  itemCode: z.string(),
  itemName: z.string(),
  unitCode: z.string(),
  warehouseId: z.guid(),
  warehouseCode: z.string(),
  openedAt: z.string(),
  availableAtOpen: StockQuantityString,
  available: StockQuantityString,
  minQuantity: StockQuantityString,
  reorderQuantity: QuantityString,
  onOrder: StockQuantityString,
  preferredVendorId: z.guid().nullable(),
  preferredVendorName: z.string().nullable(),
  purchaseRequestId: z.guid().nullable(),
  purchaseRequestNumber: z.string().nullable(),
  resolvedAt: z.string().nullable(),
  resolvedReason: ReorderAlertResolvedReasonSchema.nullable(),
});
export type ReorderAlertView = z.infer<typeof ReorderAlertViewSchema>;

export const RaiseReorderPurchaseRequestBodySchema = z.strictObject({
  requestType: PrRequestTypeSchema,
  departmentId: z.guid(),
  costCenterId: z.guid(),
  budgetCode: text(64),
  requiredBy: z.iso.date(),
  currency: CurrencySchema,
  estimatedUnitPrice: NonNegativeDecimalString,
});
export type RaiseReorderPurchaseRequestBody = z.infer<typeof RaiseReorderPurchaseRequestBodySchema>;

export const RaiseReorderPurchaseRequestResultSchema = z.strictObject({
  purchaseRequestId: z.guid(),
});
export type RaiseReorderPurchaseRequestResult = z.infer<
  typeof RaiseReorderPurchaseRequestResultSchema
>;
