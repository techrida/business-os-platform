// Statements and report layouts (P7 unit F26; F27 adds the cash flow and project profitability parts).
// Routes: names/finance/api.md section 4.7.
import { z } from 'zod';

import { DecimalString } from '../money.js';
import { GlAccountTypeSchema, GlBooksStateSchema } from '../posting/books.js';
import { CashFlowTagSchema } from './ledger.js';

export const REPORT_LAYOUT_KINDS = ['profit_and_loss', 'balance_sheet', 'cash_flow'] as const;
export const ReportLayoutKindSchema = z.enum(REPORT_LAYOUT_KINDS);
export type ReportLayoutKind = z.infer<typeof ReportLayoutKindSchema>;
export const REPORT_LAYOUT_STATUSES = ['draft', 'active', 'retired'] as const;
export const ReportLayoutStatusSchema = z.enum(REPORT_LAYOUT_STATUSES);
export type ReportLayoutStatus = z.infer<typeof ReportLayoutStatusSchema>;
export const REPORT_LAYOUT_LINE_KINDS = ['accounts', 'subtotal', 'formula'] as const;
export const ReportLayoutLineKindSchema = z.enum(REPORT_LAYOUT_LINE_KINDS);
export type ReportLayoutLineKind = z.infer<typeof ReportLayoutLineKindSchema>;

const text = (max: number) => z.string().trim().min(1).max(max);

export const StatementQuerySchema = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date(),
  compareFrom: z.iso.date().optional(),
  compareTo: z.iso.date().optional(),
  projectId: z.guid().optional(),
  costCenterId: z.guid().optional(),
  departmentId: z.guid().optional(),
});
export type StatementQuery = z.infer<typeof StatementQuerySchema>;
export const GlStatementExportBodySchema = StatementQuerySchema;
export type GlStatementExportBody = z.infer<typeof GlStatementExportBodySchema>;

export const BalanceSheetQuerySchema = z.strictObject({
  asOf: z.iso.date(),
  compareAsOf: z.iso.date().optional(),
});
export type BalanceSheetQuery = z.infer<typeof BalanceSheetQuerySchema>;
export const BalanceSheetExportBodySchema = BalanceSheetQuerySchema;
export type BalanceSheetExportBody = z.infer<typeof BalanceSheetExportBodySchema>;

export const StatementAccountDtoSchema = z.object({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
  amountNpr: DecimalString,
  compareNpr: DecimalString.nullable(),
});
export type StatementAccountDto = z.infer<typeof StatementAccountDtoSchema>;

export const StatementLineDtoSchema = z.object({
  lineNo: z.number().int(),
  label: z.string(),
  depth: z.number().int(),
  kind: ReportLayoutLineKindSchema,
  amountNpr: DecimalString,
  compareNpr: DecimalString.nullable(),
  accountIds: z.array(z.guid()),
  accounts: z.array(StatementAccountDtoSchema),
});
export type StatementLineDto = z.infer<typeof StatementLineDtoSchema>;

export const StatementDtoSchema = z.object({
  kind: ReportLayoutKindSchema,
  layoutId: z.guid(),
  isExample: z.boolean(),
  reviewed: z.boolean(),
  from: z.iso.date().nullable(),
  to: z.iso.date(),
  compareFrom: z.iso.date().nullable(),
  compareTo: z.iso.date().nullable(),
  /** First day for the account-ledger drill-down link (balance sheet: start of the fiscal year holding `to`). */
  drillFrom: z.iso.date(),
  booksState: GlBooksStateSchema,
  unpostedEvents: z.number().int(),
  /** Codes of postable accounts no accounts line of this layout picks (an account added after activation). */
  unmappedCodes: z.array(z.string()),
  lines: z.array(StatementLineDtoSchema),
});
export type StatementDto = z.infer<typeof StatementDtoSchema>;

export const ReportLineSelectorSchema = z.strictObject({
  types: z.array(GlAccountTypeSchema).min(1).optional(),
  codeFrom: z.string().trim().min(1).max(20).optional(),
  codeTo: z.string().trim().min(1).max(20).optional(),
  codes: z.array(z.string().trim().min(1).max(20)).min(1).optional(),
  cashFlowTag: CashFlowTagSchema.optional(),
  lines: z.array(z.number().int().min(1)).min(1).optional(),
  formula: z.string().trim().min(1).max(200).optional(),
});
export type ReportLineSelector = z.infer<typeof ReportLineSelectorSchema>;

export const ReportLayoutDtoSchema = z.object({
  id: z.guid(),
  kind: ReportLayoutKindSchema,
  name: z.string(),
  /** The column `version`: the layout number per kind. */
  layoutNo: z.number().int(),
  status: ReportLayoutStatusSchema,
  isExample: z.boolean(),
  signoffId: z.guid().nullable(),
  /** The column `row_version` (A8): what `expectedVersion` names. */
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ReportLayoutDto = z.infer<typeof ReportLayoutDtoSchema>;

export const ReportLayoutLineDtoSchema = z.object({
  id: z.guid(),
  lineNo: z.number().int(),
  label: z.string(),
  parentLineNo: z.number().int().nullable(),
  kind: ReportLayoutLineKindSchema,
  selector: ReportLineSelectorSchema,
  sign: z.union([z.literal(1), z.literal(-1)]),
});
export type ReportLayoutLineDto = z.infer<typeof ReportLayoutLineDtoSchema>;

export const ReportLayoutDetailDtoSchema = ReportLayoutDtoSchema.extend({
  lines: z.array(ReportLayoutLineDtoSchema),
});
export type ReportLayoutDetailDto = z.infer<typeof ReportLayoutDetailDtoSchema>;

export const ReportLayoutListQuerySchema = z.strictObject({
  kind: ReportLayoutKindSchema.optional(),
});
export type ReportLayoutListQuery = z.infer<typeof ReportLayoutListQuerySchema>;

export const CreateReportLayoutBodySchema = z.strictObject({
  kind: ReportLayoutKindSchema,
  name: text(120),
  copyFromId: z.guid().optional(),
});
export type CreateReportLayoutBody = z.infer<typeof CreateReportLayoutBodySchema>;

export const SaveReportLayoutLineSchema = z.strictObject({
  lineNo: z.number().int().min(1),
  label: text(160),
  parentLineNo: z.number().int().min(1).nullable(),
  kind: ReportLayoutLineKindSchema,
  selector: ReportLineSelectorSchema,
  sign: z.union([z.literal(1), z.literal(-1)]),
});
export type SaveReportLayoutLine = z.infer<typeof SaveReportLayoutLineSchema>;

export const SaveReportLayoutBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: text(120),
  lines: z.array(SaveReportLayoutLineSchema).max(200),
});
export type SaveReportLayoutBody = z.infer<typeof SaveReportLayoutBodySchema>;

// Project profitability (P7 unit F27). Cash flow uses StatementQuerySchema and StatementDtoSchema.
export const CashFlowExportBodySchema = StatementQuerySchema;
export type CashFlowExportBody = z.infer<typeof CashFlowExportBodySchema>;

export const ProjectProfitabilityQuerySchema = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date(),
  projectId: z.guid().optional(),
});
export type ProjectProfitabilityQuery = z.infer<typeof ProjectProfitabilityQuerySchema>;
export const ProjectProfitabilityExportBodySchema = ProjectProfitabilityQuerySchema;
export type ProjectProfitabilityExportBody = z.infer<typeof ProjectProfitabilityExportBodySchema>;

export const TimesheetCostMemoSchema = z.object({
  currency: z.string().length(3),
  amount: DecimalString,
});
export type TimesheetCostMemo = z.infer<typeof TimesheetCostMemoSchema>;

export const ProjectProfitabilityRowDtoSchema = z.strictObject({
  projectId: z.guid(),
  projectName: z.string(),
  revenueNpr: DecimalString,
  directCostNpr: DecimalString,
  marginNpr: DecimalString,
  /** Two decimals; null when revenue is zero. */
  marginPct: z.string().nullable(),
  /** Approved timesheet cost in the range per currency; null for a caller without project.cost.read. Memo only. */
  timesheetCost: z.array(TimesheetCostMemoSchema).nullable(),
});
export type ProjectProfitabilityRowDto = z.infer<typeof ProjectProfitabilityRowDtoSchema>;

export const ProjectProfitabilityDtoSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  booksState: GlBooksStateSchema,
  unpostedEvents: z.number().int(),
  reviewed: z.boolean(),
  timesheetCostVisible: z.boolean(),
  rows: z.array(ProjectProfitabilityRowDtoSchema),
  totalRevenueNpr: DecimalString,
  totalDirectCostNpr: DecimalString,
  totalMarginNpr: DecimalString,
});
export type ProjectProfitabilityDto = z.infer<typeof ProjectProfitabilityDtoSchema>;
