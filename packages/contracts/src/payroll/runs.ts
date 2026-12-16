// Payroll runs, payslips (as the run writes them) and payroll exceptions (P7 unit F30). names/finance/api.md 5.15.
// F31 widens PAYSLIP_STATUSES and adds the publication fields; F32 adds the payout link.
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { DecimalString } from '../money.js';
import { PayrollComponentKindSchema } from './config.js';

const id = z.guid();
const instant = z.iso.datetime({ offset: true });
const money = DecimalString;

export const PAYROLL_RUN_KINDS = ['regular', 'off_cycle'] as const;
export const PayrollRunKindSchema = z.enum(PAYROLL_RUN_KINDS);
export type PayrollRunKind = z.infer<typeof PayrollRunKindSchema>;

export const PAYROLL_RUN_STATUSES = [
  'draft',
  'calculated',
  'pending_approval',
  'locked',
  'superseded',
  'cancelled',
] as const;
export const PayrollRunStatusSchema = z.enum(PAYROLL_RUN_STATUSES);
export type PayrollRunStatus = z.infer<typeof PayrollRunStatusSchema>;

export const PAYSLIP_STATUSES = ['draft', 'final', 'published', 'unpublished'] as const;
export const PayslipStatusSchema = z.enum(PAYSLIP_STATUSES);
export type PayslipStatus = z.infer<typeof PayslipStatusSchema>;

export const PAYROLL_EXCEPTION_CODES = [
  'NO_SALARY',
  'NEGATIVE_NET',
  'EXAMPLE_CONFIG',
  'MISSING_INPUT',
  'NO_BANK_ACCOUNT',
  'FORMULA_ERROR',
] as const;
export const PayrollExceptionCodeSchema = z.enum(PAYROLL_EXCEPTION_CODES);
export type PayrollExceptionCode = z.infer<typeof PayrollExceptionCodeSchema>;

export const PAYROLL_EXCEPTION_SEVERITIES = ['blocks', 'warns'] as const;
export const PayrollExceptionSeveritySchema = z.enum(PAYROLL_EXCEPTION_SEVERITIES);
export type PayrollExceptionSeverity = z.infer<typeof PayrollExceptionSeveritySchema>;

/** Plain words per exception code, shown on the run page. */
export const PAYROLL_EXCEPTION_TEXT: Readonly<Record<PayrollExceptionCode, string>> = {
  NO_SALARY: 'No salary is in force for this month',
  NEGATIVE_NET: 'Net pay is below zero',
  EXAMPLE_CONFIG: 'Some payroll settings are examples an accountant has not reviewed',
  MISSING_INPUT: 'An input the formula needs is missing from the register',
  NO_BANK_ACCOUNT: 'No active primary bank account',
  FORMULA_ERROR: 'A formula could not be calculated',
};

export const PayrollRunListQuerySchema = z.strictObject({
  fiscalPeriodId: id.optional(),
  status: PayrollRunStatusSchema.optional(),
  ...limitOffset({ max: 100, fallback: 50 }),
});
export type PayrollRunListQuery = z.infer<typeof PayrollRunListQuerySchema>;

export const CreatePayrollRunBodySchema = z.strictObject({
  fiscalPeriodId: id,
  kind: PayrollRunKindSchema,
  isTrial: z.boolean(),
});
export type CreatePayrollRunBody = z.infer<typeof CreatePayrollRunBodySchema>;

export const PayrollRunTotalsSchema = z.strictObject({
  gross: money,
  deductions: money,
  employerContributions: money,
  net: money,
  employees: z.number().int(),
});
export type PayrollRunTotals = z.infer<typeof PayrollRunTotalsSchema>;

export const PayrollRunDtoSchema = z.strictObject({
  id,
  fiscalPeriodId: id,
  runVersion: z.number().int(),
  kind: PayrollRunKindSchema,
  isTrial: z.boolean(),
  inputRegisterId: id,
  inputRegisterVersion: z.number().int(),
  status: PayrollRunStatusSchema,
  totals: PayrollRunTotalsSchema,
  configHash: z.string().nullable(),
  approvalRequestId: id.nullable(),
  preparedBy: id,
  calculatedAt: instant.nullable(),
  lockedAt: instant.nullable(),
  supersededReason: z.string().nullable(),
  version: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  periodName: z.string(),
  preparedByName: z.string(),
  calculating: z.boolean(),
});
export type PayrollRunDto = z.infer<typeof PayrollRunDtoSchema>;

export const PayrollRunDetailDtoSchema = PayrollRunDtoSchema.extend({
  blockers: z.number().int(),
  warnings: z.number().int(),
  payslipCount: z.number().int(),
  publishedCount: z.number().int(),
  paidCount: z.number().int(),
  usesExample: z.boolean(),
});
export type PayrollRunDetailDto = z.infer<typeof PayrollRunDetailDtoSchema>;

export const PayrollExceptionDtoSchema = z.strictObject({
  id,
  runId: id,
  employeeId: id.nullable(),
  code: PayrollExceptionCodeSchema,
  detail: z.record(z.string(), z.string()),
  severity: PayrollExceptionSeveritySchema,
  resolved: z.boolean(),
  resolvedBy: id.nullable(),
  resolvedAt: instant.nullable(),
  createdAt: instant,
  updatedAt: instant,
  employeeName: z.string().nullable(),
  reasonText: z.string(),
});
export type PayrollExceptionDto = z.infer<typeof PayrollExceptionDtoSchema>;

export const PayslipRowDtoSchema = z.strictObject({
  id,
  runId: id,
  employeeId: id,
  gross: money,
  deductions: money,
  net: money,
  status: PayslipStatusSchema,
  documentId: id.nullable(),
  publishedAt: instant.nullable(),
  publishedBy: id.nullable(),
  unpublishedAt: instant.nullable(),
  unpublishReason: z.string().nullable(),
  createdAt: instant,
  updatedAt: instant,
  employeeName: z.string(),
  employeeCode: z.string(),
  periodName: z.string(),
});
export type PayslipRowDto = z.infer<typeof PayslipRowDtoSchema>;

export const PayslipLineDtoSchema = z.strictObject({
  id,
  payslipId: id,
  componentId: id,
  componentVersionId: id,
  inputs: z.record(z.string(), z.string()),
  amount: money,
  createdAt: instant,
  code: z.string(),
  name: z.string(),
  kind: PayrollComponentKindSchema,
});
export type PayslipLineDto = z.infer<typeof PayslipLineDtoSchema>;

export const PayslipDetailDtoSchema = PayslipRowDtoSchema.extend({
  lines: z.array(PayslipLineDtoSchema),
});
export type PayslipDetailDto = z.infer<typeof PayslipDetailDtoSchema>;

export const PayslipPageQuerySchema = z.strictObject({
  ...limitOffset({ max: 200, fallback: 100 }),
});
export type PayslipPageQuery = z.infer<typeof PayslipPageQuerySchema>;
