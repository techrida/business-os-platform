// Salary structures and protected salaries (P7 unit F29). Routes: names/finance/api.md section 4.22.
import { z } from 'zod';

import { limitOffset, searchParam } from '../list-query.js';
import { DecimalString } from '../money.js';

export const SALARY_STRUCTURE_STATUSES = ['active', 'retired'] as const;
export const SalaryStructureStatusSchema = z.enum(SALARY_STRUCTURE_STATUSES);
export type SalaryStructureStatus = z.infer<typeof SalaryStructureStatusSchema>;

export const EMPLOYEE_SALARY_STATUSES = [
  'pending_approval',
  'active',
  'rejected',
  'superseded',
] as const;
export const EmployeeSalaryStatusSchema = z.enum(EMPLOYEE_SALARY_STATUSES);
export type EmployeeSalaryStatus = z.infer<typeof EmployeeSalaryStatusSchema>;

const text = (max: number) => z.string().trim().min(1).max(max);
const ver = z.number().int().min(1);

export const SalaryStructureComponentSchema = z.strictObject({
  componentId: z.guid(),
  defaultAmount: DecimalString.optional(),
  formulaOverride: z.string().optional(),
});
export type SalaryStructureComponentInput = z.infer<typeof SalaryStructureComponentSchema>;

export const SalaryAmountSchema = z.strictObject({ componentId: z.guid(), amount: DecimalString });
export type SalaryAmountInput = z.infer<typeof SalaryAmountSchema>;

export const SalaryStructureDtoSchema = z.strictObject({
  id: z.guid(),
  name: z.string(),
  components: z.array(SalaryStructureComponentSchema),
  status: SalaryStructureStatusSchema,
  version: z.number().int(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type SalaryStructureDto = z.infer<typeof SalaryStructureDtoSchema>;

export const SaveSalaryStructureBodySchema = z.strictObject({
  expectedVersion: ver.optional(),
  name: text(120),
  components: z.array(SalaryStructureComponentSchema),
  status: SalaryStructureStatusSchema.optional(),
});
export type SaveSalaryStructureBody = z.infer<typeof SaveSalaryStructureBodySchema>;

export const PayrollEmployeeListQuerySchema = z.strictObject({
  q: searchParam.optional(),
  hasSalary: z.enum(['true', 'false']).optional(),
  ...limitOffset(),
});
export type PayrollEmployeeListQuery = z.infer<typeof PayrollEmployeeListQuerySchema>;

/** One employee in the salary list. Holds no amount (design-finance.md:762). */
export const PayrollEmployeeRowDtoSchema = z.strictObject({
  employeeId: z.guid(),
  employeeName: z.string(),
  employeeCode: z.string(),
  structureName: z.string().nullable(),
  effectiveFrom: z.iso.date().nullable(),
  pendingChange: z.boolean(),
});
export type PayrollEmployeeRowDto = z.infer<typeof PayrollEmployeeRowDtoSchema>;

export const EmployeeSalaryDtoSchema = z.strictObject({
  id: z.guid(),
  employeeId: z.guid(),
  effectiveFrom: z.iso.date(),
  effectiveTo: z.iso.date().nullable(),
  structureId: z.guid(),
  amounts: z.array(SalaryAmountSchema),
  status: EmployeeSalaryStatusSchema,
  approvalRequestId: z.guid().nullable(),
  requestedBy: z.guid(),
  version: z.number().int(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  structureName: z.string(),
  requestedByName: z.string(),
});
export type EmployeeSalaryDto = z.infer<typeof EmployeeSalaryDtoSchema>;

export const EmployeeSalaryHistoryDtoSchema = z.strictObject({
  employeeId: z.guid(),
  employeeName: z.string(),
  current: EmployeeSalaryDtoSchema.nullable(),
  pending: EmployeeSalaryDtoSchema.nullable(),
  history: z.array(EmployeeSalaryDtoSchema),
});
export type EmployeeSalaryHistoryDto = z.infer<typeof EmployeeSalaryHistoryDtoSchema>;

export const ChangeEmployeeSalaryBodySchema = z.strictObject({
  effectiveFrom: z.iso.date(),
  structureId: z.guid(),
  amounts: z.array(SalaryAmountSchema).min(1),
  reason: text(500),
});
export type ChangeEmployeeSalaryBody = z.infer<typeof ChangeEmployeeSalaryBodySchema>;
