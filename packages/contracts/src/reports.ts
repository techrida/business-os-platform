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

// Unit C04: approval age bands and expiry windows of the Commercial dashboard.
export const APPROVAL_AGE_BANDS = ['under_24h', 'h24_72', 'over_72h'] as const;
export const ApprovalAgeBandSchema = z.enum(APPROVAL_AGE_BANDS);
export type ApprovalAgeBand = z.infer<typeof ApprovalAgeBandSchema>;
export const APPROVAL_AGE_BAND_LABELS: Readonly<Record<ApprovalAgeBand, string>> = {
  under_24h: 'Under 24 hours',
  h24_72: '24 to 72 hours',
  over_72h: 'Over 72 hours',
};

export const EXPIRY_WINDOWS = ['d7', 'd14', 'd30'] as const;
export const ExpiryWindowSchema = z.enum(EXPIRY_WINDOWS);
export type ExpiryWindow = z.infer<typeof ExpiryWindowSchema>;
export const EXPIRY_WINDOW_DAYS: Readonly<Record<ExpiryWindow, number>> = {
  d7: 7,
  d14: 14,
  d30: 30,
};
export const EXPIRY_WINDOW_LABELS: Readonly<Record<ExpiryWindow, string>> = {
  d7: 'Next 7 days',
  d14: 'Next 14 days',
  d30: 'Next 30 days',
};

/** Executive figures: counts have no currency; money stays separate for each currency. */
export const ReportTileValueSchema = z.object({
  currency: CurrencySchema.nullable(),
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
