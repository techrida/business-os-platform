import { z } from 'zod';

/** How SupplyReportView formats a column. */
export const SupplyReportColumnSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  kind: z.enum(['text', 'quantity', 'money', 'date', 'percent', 'link']),
});
export type SupplyReportColumn = z.infer<typeof SupplyReportColumnSchema>;

/** One report as the API returns it: every value is text (decimals as strings), null for an empty cell. */
export const SupplyReportTableSchema = z.strictObject({
  name: z.string(),
  title: z.string(),
  columns: z.array(SupplyReportColumnSchema),
  rows: z.array(z.record(z.string(), z.string().nullable())),
  totals: z.record(z.string(), z.string()).nullable(),
});
export type SupplyReportTable = z.infer<typeof SupplyReportTableSchema>;
