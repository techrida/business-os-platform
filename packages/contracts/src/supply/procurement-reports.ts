// Procurement reports and the Buying desk (unit S12). The table itself is SupplyReportTable (report-table.ts).
import { z } from 'zod';

import { limitOffset, multi } from '../list-query.js';

/** Route names of the nine reports, in hub order (names/supply/keys.md 12.2). */
export const PROCUREMENT_REPORT_NAMES = [
  'purchase-requests',
  'rfqs',
  'comparisons',
  'purchase-orders',
  'receipts',
  'bills',
  'open-commitments',
  'vendor-performance',
  'project-purchases',
] as const;
export const ProcurementReportNameSchema = z.enum(PROCUREMENT_REPORT_NAMES);
export type ProcurementReportName = z.infer<typeof ProcurementReportNameSchema>;

const filterFields = {
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  vendorId: z.guid().optional(),
  projectId: z.guid().optional(),
  status: multi(z.string().max(40)),
};

/** One page of a report. A filter a report does not use is ignored. */
export const ProcurementReportQuerySchema = z.strictObject({ ...filterFields, ...limitOffset() });
export type ProcurementReportQuery = z.infer<typeof ProcurementReportQuerySchema>;

/** The CSV export: the same filters, every row. */
export const ProcurementReportExportQuerySchema = z.strictObject(filterFields);
export type ProcurementReportExportQuery = z.infer<typeof ProcurementReportExportQuerySchema>;

/** The four counts of the Buying desk card, within the caller's purchase request scope. */
export const BuyingDeskViewSchema = z.strictObject({
  prsAwaitingSourcing: z.number().int(),
  rfqsClosingSoon: z.number().int(),
  posAwaitingReceipt: z.number().int(),
  emergencyReviewsDue: z.number().int(),
});
export type BuyingDeskView = z.infer<typeof BuyingDeskViewSchema>;
