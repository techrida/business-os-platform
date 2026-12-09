// Stock ledger contracts (P7 unit S22): movement and source types, and the quantity strings stock uses.
import { z } from 'zod';

export const STOCK_MOVEMENT_TYPES = [
  'receipt',
  'receipt_reversal',
  'delivery',
  'customer_return',
  'vendor_return',
  'issue',
  'issue_reversal',
  'transfer_out',
  'transfer_in',
  'adjustment_in',
  'adjustment_out',
  'revaluation',
] as const;
export const StockMovementTypeSchema = z.enum(STOCK_MOVEMENT_TYPES);
export type StockMovementType = z.infer<typeof StockMovementTypeSchema>;

export const STOCK_MOVEMENT_SOURCE_TYPES = [
  'receipt',
  'delivery_order',
  'stock_issue',
  'stock_transfer',
  'stock_return',
  'stock_adjustment',
  'vendor_bill',
] as const;
export const StockMovementSourceTypeSchema = z.enum(STOCK_MOVEMENT_SOURCE_TYPES);
export type StockMovementSourceType = z.infer<typeof StockMovementSourceTypeSchema>;

export const STOCK_RESERVATION_SOURCE_TYPES = ['delivery_order'] as const;

/** A signed stock quantity, at most 4 decimals (a movement row). */
export const SignedQuantityString = z.string().regex(/^-?\d{1,14}(\.\d{1,4})?$/);
/** A stock quantity that may be zero, at most 4 decimals (on hand, reserved, available). */
export const StockQuantityString = z.string().regex(/^\d{1,14}(\.\d{1,4})?$/);
