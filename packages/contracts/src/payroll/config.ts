// Payroll configuration contracts (P7 F28; names/finance/api.md 5.15). Salary structures: F29 (salaries.ts).
import { z } from 'zod';

import { DecimalString } from '../money.js';

const id = z.guid();
const date = z.iso.date();
const money = DecimalString;
const ver = z.number().int().min(1);
const text = (max: number) => z.string().trim().min(1).max(max);

export const PAYROLL_COMPONENT_KINDS = [
  'earning',
  'deduction',
  'employer_contribution',
  'recovery',
] as const;
export const PayrollComponentKindSchema = z.enum(PAYROLL_COMPONENT_KINDS);
export type PayrollComponentKind = z.infer<typeof PayrollComponentKindSchema>;
export const PAYROLL_COMPONENT_CALCS = ['fixed', 'formula', 'input', 'table'] as const;
export const PayrollComponentCalcSchema = z.enum(PAYROLL_COMPONENT_CALCS);
export type PayrollComponentCalc = z.infer<typeof PayrollComponentCalcSchema>;
export const PAYROLL_COMPONENT_STATUSES = ['active', 'retired'] as const;
export const PayrollComponentStatusSchema = z.enum(PAYROLL_COMPONENT_STATUSES);
export type PayrollComponentStatus = z.infer<typeof PayrollComponentStatusSchema>;

/** Names a formula may read from the month's inputs (People's PAYROLL_INPUT_LINE_KINDS, names/people/tables.md:1806). */
export const PAYROLL_FORMULA_INPUTS = [
  'period_days',
  'working_days',
  'present_days',
  'paid_leave_days',
  'unpaid_leave_days',
  'absent_days',
  'late_minutes',
  'overtime_minutes',
  'worked_non_working_days',
  'advance_recovery',
  'manual_deduction',
  'manual_addition',
  'prior_period_adjustment',
] as const;

/** A lower-case name: parameter keys, input names, table keys inside a formula. */
const LowerName = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
/** A decimal parameter value: up to 15 digits before and 6 after the point, optional minus. */
export const PayrollParamValueSchema = z.string().regex(/^-?\d{1,15}(\.\d{1,6})?$/);

export const PayrollComponentVersionDtoSchema = z.strictObject({
  id,
  componentId: id,
  effectiveFrom: date,
  effectiveTo: date.nullable(),
  formula: z.string().nullable(),
  params: z.record(z.string(), z.string()),
  isExample: z.boolean(),
  signoffId: id.nullable(),
  createdBy: id,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type PayrollComponentVersionDto = z.infer<typeof PayrollComponentVersionDtoSchema>;

export const PayrollComponentDtoSchema = z.strictObject({
  id,
  code: z.string(),
  name: z.string(),
  kind: PayrollComponentKindSchema,
  calc: PayrollComponentCalcSchema,
  tags: z.array(z.string()),
  sort: z.number().int(),
  status: PayrollComponentStatusSchema,
  retiredAt: z.iso.datetime().nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  versions: z.array(PayrollComponentVersionDtoSchema),
  linked: z.boolean(),
});
export type PayrollComponentDto = z.infer<typeof PayrollComponentDtoSchema>;

export const ComponentVersionInputSchema = z.strictObject({
  effectiveFrom: date,
  formula: z.string().max(2000).optional(),
  params: z.record(LowerName, PayrollParamValueSchema).refine((p) => Object.keys(p).length <= 20),
});
export type ComponentVersionInput = z.infer<typeof ComponentVersionInputSchema>;

export const CreatePayrollComponentBodySchema = z.strictObject({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,29}$/),
  name: text(120),
  kind: PayrollComponentKindSchema,
  calc: PayrollComponentCalcSchema,
  tags: z.array(z.string().max(40)).max(10),
  sort: z.number().int().min(0),
  version: ComponentVersionInputSchema,
});
export type CreatePayrollComponentBody = z.infer<typeof CreatePayrollComponentBodySchema>;

export const UpdatePayrollComponentBodySchema = z.strictObject({
  expectedVersion: ver,
  component: z.strictObject({
    name: text(120).optional(),
    tags: z.array(z.string().max(40)).max(10).optional(),
    sort: z.number().int().min(0).optional(),
    status: PayrollComponentStatusSchema.optional(),
  }),
});
export type UpdatePayrollComponentBody = z.infer<typeof UpdatePayrollComponentBodySchema>;

export const CreateComponentVersionBodySchema = ComponentVersionInputSchema;
export type CreateComponentVersionBody = z.infer<typeof CreateComponentVersionBodySchema>;

export const PayrollTableBandSchema = z.strictObject({
  from: money,
  to: money.nullable(),
  rate: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/),
  fixed: money,
});
export type PayrollTableBand = z.infer<typeof PayrollTableBandSchema>;

export const PayrollTableDtoSchema = z.strictObject({
  id,
  key: z.string(),
  effectiveFrom: date,
  effectiveTo: date.nullable(),
  dimension: z.record(z.string(), z.string()),
  rows: z.array(PayrollTableBandSchema),
  isExample: z.boolean(),
  signoffId: id.nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type PayrollTableDto = z.infer<typeof PayrollTableDtoSchema>;

export const PayrollTableListQuerySchema = z.strictObject({ key: z.string().optional() });
export type PayrollTableListQuery = z.infer<typeof PayrollTableListQuerySchema>;

export const SavePayrollTableBodySchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
  effectiveFrom: date,
  dimension: z
    .record(LowerName, z.string().min(1).max(40))
    .refine((d) => Object.keys(d).length <= 5),
  rows: z.array(PayrollTableBandSchema).min(1).max(20),
});
export type SavePayrollTableBody = z.infer<typeof SavePayrollTableBodySchema>;

export const TestCalculationBodySchema = z.strictObject({
  asOf: date,
  amounts: z.array(z.strictObject({ componentId: id, amount: money })).max(100),
  inputs: z.partialRecord(z.enum(PAYROLL_FORMULA_INPUTS), PayrollParamValueSchema),
  draftFormula: z.strictObject({ componentId: id, formula: z.string().max(2000) }).optional(),
});
export type TestCalculationBody = z.infer<typeof TestCalculationBodySchema>;

export const TestCalculationLineSchema = z.strictObject({
  componentId: id,
  code: z.string(),
  kind: PayrollComponentKindSchema,
  amount: money,
  inputs: z.record(z.string(), z.string()),
});
export type TestCalculationLine = z.infer<typeof TestCalculationLineSchema>;

export const TestCalculationDtoSchema = z.strictObject({
  lines: z.array(TestCalculationLineSchema),
  gross: money,
  deductions: money,
  net: money,
  usesExample: z.boolean(),
});
export type TestCalculationDto = z.infer<typeof TestCalculationDtoSchema>;
