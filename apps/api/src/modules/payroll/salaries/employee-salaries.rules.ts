// Pure rules of salary structures and employee salaries (P7 F29): amount checks, the approval title and snapshot a
// requester's approvers read, DTO mapping and the API copy of the seed workflow spec.
import type {
  EmployeeSalaryDto,
  SalaryStructureDto,
} from '@bos/contracts';
import type { EmployeeSalaryRow, SalaryStructureRow } from '@bos/db';

export type { EmployeeSalaryRow, SalaryStructureRow };

export interface SalaryIssue {
  message: string;
  componentId?: string;
}

/** R1: rules of a salary's amounts. First broken rule wins. */
export function salaryAmountsIssue(
  _amounts: readonly { componentId: string; amount: string }[],
  _structureComponentIds: readonly string[],
  _activeComponentIds: ReadonlySet<string>,
): SalaryIssue | null {
  throw new Error('not implemented');
}

/** R2: rules of a structure's component list. */
export function structureComponentIssue(
  _components: readonly { componentId: string; defaultAmount?: string | undefined }[],
  _activeComponentIds: ReadonlySet<string>,
): SalaryIssue | null {
  throw new Error('not implemented');
}

export function salaryChangeTitle(_ref: { displayName: string; employeeNo: string }): string {
  throw new Error('not implemented');
}

export function salaryChangeSnapshot(
  _ref: { id: string; displayName: string; employeeNo: string },
  _body: { effectiveFrom: string; structureId: string; reason: string },
  _structureName: string,
): Record<string, string> {
  throw new Error('not implemented');
}

export function salaryStructureDto(_row: SalaryStructureRow): SalaryStructureDto {
  throw new Error('not implemented');
}

export function employeeSalaryDto(
  _row: EmployeeSalaryRow,
  _structureName: string,
  _requestedByName: string,
): EmployeeSalaryDto {
  throw new Error('not implemented');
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
