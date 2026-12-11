// Contracts of the reports hub (US-133, unit C03; tiles C05, export C04). A report answers columns and rows for its
// table and one series per currency for its chart: amounts in different currencies are never added together.
import { z } from 'zod';

import { CurrencySchema, DecimalString } from './money.js';

const isoDate = z.iso.date();

export const ReportFiltersSchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  owner: z.guid().optional(),
  source: z.string().trim().min(1).max(80).optional(),
  currency: CurrencySchema.optional(),
  groupBy: z.string().trim().min(1).max(40).optional(),
});
export type ReportFilters = z.infer<typeof ReportFiltersSchema>;

export const REPORT_COLUMN_KINDS = ['text', 'number', 'money', 'percent', 'date'] as const;
export const ReportColumnKindSchema = z.enum(REPORT_COLUMN_KINDS);
export type ReportColumnKind = z.infer<typeof ReportColumnKindSchema>;

export const ReportColumnSchema = z.object({
  key: z.string(),
  label: z.string(),
  kind: ReportColumnKindSchema,
});
export type ReportColumn = z.infer<typeof ReportColumnSchema>;

export const ReportPointSchema = z.object({
  x: z.string(),
  y: DecimalString,
  href: z.string().nullable(),
});
export type ReportPoint = z.infer<typeof ReportPointSchema>;

export const ReportSeriesSchema = z.object({
  key: z.string(),
  label: z.string(),
  currency: CurrencySchema.nullable(),
  points: z.array(ReportPointSchema),
});
export type ReportSeries = z.infer<typeof ReportSeriesSchema>;

export const ReportResultSchema = z.object({
  key: z.string(),
  title: z.string(),
  definition: z.string(),
  columns: z.array(ReportColumnSchema),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  series: z.array(ReportSeriesSchema),
  rowCount: z.number(),
});
export type ReportResult = z.infer<typeof ReportResultSchema>;

export const ReportListItemSchema = z.object({
  key: z.string(),
  title: z.string(),
  definition: z.string(),
  group: z.string(),
  groupHeading: z.string(),
  canExport: z.boolean(),
  /** null for a ReportDefinition (the hub opens /reports/<key>); the link's own page for a ReportLink. */
  href: z.string().nullable(),
});
export type ReportListItem = z.infer<typeof ReportListItemSchema>;

// Unit C05: executive tiles on the Reports page.
export const ReportTileValueSchema = z.object({
  /** null for a count; the value's currency for an amount. Amounts of two currencies are never added. */
  currency: CurrencySchema.nullable(),
  /** Decimal text, for example '125000.00' or '7'. */
  value: z.string().regex(/^-?\d+(\.\d+)?$/),
});
export type ReportTileValue = z.infer<typeof ReportTileValueSchema>;

export const ReportTileDtoSchema = z.object({
  key: z.string(),
  label: z.string(),
  reportKey: z.string(),
  values: z.array(ReportTileValueSchema).min(1),
});
export type ReportTileDto = z.infer<typeof ReportTileDtoSchema>;
