// The stock valuation start date of one legal entity (P7 unit F35; ruling 6). Routes: GET /v1/gl/stock-valuation,
// POST /v1/gl/stock-valuation/start.
import { z } from 'zod';

const id = z.guid();
const ver = z.number().int().min(1);
const date = z.iso.date();

export const StockValuationDtoSchema = z.strictObject({
  /** gl_books.stock_valuation_start_date; null until set. Set once. */
  startDate: date.nullable(),
  /** True when Supply's bill matching (S27) has registered its source. */
  available: z.boolean(),
  /** Active item categories with no gl_account_links row of purpose inventory. */
  categoriesMissingLinks: z.array(z.strictObject({ ownerId: id, label: z.string() })),
  /** gl_books.version; send it back as expectedVersion. */
  version: z.number().int(),
});
export type StockValuationDto = z.infer<typeof StockValuationDtoSchema>;

export const StartStockValuationBodySchema = z.strictObject({
  expectedVersion: ver,
  startDate: date,
});
export type StartStockValuationBody = z.infer<typeof StartStockValuationBodySchema>;
