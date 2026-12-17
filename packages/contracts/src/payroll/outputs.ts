import { z } from 'zod';
import { DecimalString } from '../money.js';

export const PAYROLL_REPORT_KEYS = [
  'payroll_register',
  'net_pay_bank_list',
  'tds_on_salary',
  'ssf_contribution',
  'pf_contribution',
  'cit_contribution',
] as const;
export const PayrollReportKeySchema = z.enum(PAYROLL_REPORT_KEYS);
export type PayrollReportKey = z.infer<typeof PayrollReportKeySchema>;

/** The component tag each statutory report reads (report columns come from configuration). */
export const PAYROLL_REPORT_TAGS = {
  tds_on_salary: 'tds',
  ssf_contribution: 'ssf',
  pf_contribution: 'pf',
  cit_contribution: 'cit',
} as const satisfies Partial<Record<PayrollReportKey, string>>;

export const PAYROLL_REPORT_TITLES = {
  payroll_register: 'Payroll register',
  net_pay_bank_list: 'Net pay bank list',
  tds_on_salary: 'TDS on salaries',
  ssf_contribution: 'Social security fund contributions',
  pf_contribution: 'Provident fund contributions',
  cit_contribution: 'Citizen investment trust contributions',
} as const satisfies Record<PayrollReportKey, string>;

export const CreatePayrollPayoutBatchBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  fromBankAccountId: z.guid(),
  paidOn: z.iso.date(),
});
export type CreatePayrollPayoutBatchBody = z.infer<typeof CreatePayrollPayoutBatchBodySchema>;

export const PayrollReportQuerySchema = z
  .strictObject({
    runId: z.guid().optional(),
    fiscalPeriodId: z.guid().optional(),
    export: z.literal('1').optional(),
  })
  .refine((q) => (q.runId === undefined) !== (q.fiscalPeriodId === undefined), {
    path: ['runId'],
    message: 'Give a run or a period',
  });
export type PayrollReportQuery = z.infer<typeof PayrollReportQuerySchema>;

export const PayrollReportColumnSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  kind: z.enum(['text', 'money', 'number']),
});
export type PayrollReportColumn = z.infer<typeof PayrollReportColumnSchema>;

export const PayrollReportDtoSchema = z.strictObject({
  key: PayrollReportKeySchema,
  title: z.string(),
  isExample: z.boolean(),
  columns: z.array(PayrollReportColumnSchema),
  rows: z.array(z.record(z.string(), z.string())),
  totals: z.record(z.string(), z.string()),
});
export type PayrollReportDto = z.infer<typeof PayrollReportDtoSchema>;

export const SalaryProofFileBodySchema = z.strictObject({
  filename: z.string().min(1).max(255),
  declaredMime: z.string().min(1).max(127),
  sizeBytes: z.number().int().positive(),
});
export type SalaryProofFileBody = z.infer<typeof SalaryProofFileBodySchema>;

export const LinkSalaryProofBodySchema = z.strictObject({ documentId: z.guid() });
export type LinkSalaryProofBody = z.infer<typeof LinkSalaryProofBodySchema>;

export const PayrollRunOutputsBatchSchema = z.strictObject({
  id: z.guid(),
  number: z.string(),
  status: z.enum(['draft', 'exported', 'confirmed', 'cancelled']),
  totalAmount: DecimalString,
  payoutCount: z.number().int(),
});

export const PayrollRunOutputsDtoSchema = z.strictObject({
  runId: z.guid(),
  runVersion: z.number().int(),
  version: z.number().int(),
  periodName: z.string(),
  fiscalPeriodId: z.guid(),
  status: z.string(),
  isTrial: z.boolean(),
  payslipCount: z.number().int(),
  payableCount: z.number().int(),
  payableNet: DecimalString,
  recordedCount: z.number().int(),
  paidCount: z.number().int(),
  withoutProofCount: z.number().int(),
  batches: z.array(PayrollRunOutputsBatchSchema),
});
export type PayrollRunOutputsDto = z.infer<typeof PayrollRunOutputsDtoSchema>;
