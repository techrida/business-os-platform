import { z } from 'zod';

/** How SupplyReportView formats a column. */
export const SupplyReportColumnSchema = z.strictObject({});
export type SupplyReportColumn = z.infer<typeof SupplyReportColumnSchema>;

/** One report as the API returns it: every value is text (decimals as strings), null for an empty cell. */
export const SupplyReportTableSchema = z.strictObject({});
export type SupplyReportTable = z.infer<typeof SupplyReportTableSchema>;
