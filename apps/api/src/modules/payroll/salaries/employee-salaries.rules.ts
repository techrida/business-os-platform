// Pure rules of salary structures and employee salaries (P7 F29): amount checks, the approval title and snapshot a
// requester's approvers read, DTO mapping and the API copy of the seed workflow spec.
import type { EmployeeSalaryDto, SalaryStructureDto } from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import type { employeeSalaries, salaryStructures } from '@bos/db';

export type SalaryStructureRow = typeof salaryStructures.$inferSelect;
export type EmployeeSalaryRow = typeof employeeSalaries.$inferSelect;

export interface SalaryIssue {
  message: string;
  componentId?: string;
}

/** R1: rules of a salary's amounts. First broken rule wins. */
export function salaryAmountsIssue(
  amounts: readonly { componentId: string; amount: string }[],
  structureComponentIds: readonly string[],
  activeComponentIds: ReadonlySet<string>,
): SalaryIssue | null {
  const seen = new Set<string>();
  for (const { componentId } of amounts) {
    if (seen.has(componentId)) return { message: 'A component appears twice', componentId };
    seen.add(componentId);
  }
  for (const { componentId } of amounts) {
    if (!activeComponentIds.has(componentId))
      return { message: 'This payroll component is not in use', componentId };
  }
  const inStructure = new Set(structureComponentIds);
  for (const { componentId } of amounts) {
    if (!inStructure.has(componentId))
      return { message: 'This component is not part of the chosen salary structure', componentId };
  }
  for (const { componentId, amount } of amounts) {
    if (new Dec(amount).isNegative())
      return { message: 'An amount cannot be below zero', componentId };
  }
  return null;
}

/** R2: rules of a structure's component list. */
export function structureComponentIssue(
  components: readonly { componentId: string; defaultAmount?: string | undefined }[],
  activeComponentIds: ReadonlySet<string>,
): SalaryIssue | null {
  const seen = new Set<string>();
  for (const { componentId } of components) {
    if (seen.has(componentId)) return { message: 'A component appears twice', componentId };
    seen.add(componentId);
  }
  for (const { componentId } of components) {
    if (!activeComponentIds.has(componentId))
      return { message: 'This payroll component is not in use', componentId };
  }
  for (const { componentId, defaultAmount } of components) {
    if (defaultAmount !== undefined && new Dec(defaultAmount).isNegative())
      return { message: 'A default amount cannot be below zero', componentId };
  }
  return null;
}

export function salaryChangeTitle(ref: { displayName: string; employeeNo: string }): string {
  return `Salary change: ${ref.displayName} (${ref.employeeNo})`;
}

export function salaryChangeSnapshot(
  ref: { id: string; displayName: string; employeeNo: string },
  body: { effectiveFrom: string; structureId: string; reason: string },
  structureName: string,
): Record<string, string> {
  return {
    employeeId: ref.id,
    employeeName: ref.displayName,
    employeeNo: ref.employeeNo,
    effectiveFrom: body.effectiveFrom,
    structureId: body.structureId,
    structureName,
    reason: body.reason,
  };
}

export function salaryStructureDto(row: SalaryStructureRow): SalaryStructureDto {
  return {
    id: row.id,
    name: row.name,
    components: row.components,
    status: row.status,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function employeeSalaryDto(
  row: EmployeeSalaryRow,
  structureName: string,
  requestedByName: string,
): EmployeeSalaryDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    structureId: row.structureId,
    amounts: row.amounts,
    status: row.status,
    approvalRequestId: row.approvalRequestId,
    requestedBy: row.requestedBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    structureName,
    requestedByName,
  };
}

/** Copy of EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts; workflow-seed-parity.test.ts pins it. */
export const EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC: unknown = {
  documentType: 'employee_salary_change',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance checks a salary change',
    },
    {
      id: 'founder',
      kind: 'role',
      role: 'founder',
      reason: 'The Founder approves a salary change',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};
