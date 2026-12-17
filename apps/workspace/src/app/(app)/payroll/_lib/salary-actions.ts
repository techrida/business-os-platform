'use server';

import {
  changeEmployeeSalary,
  createSalaryStructure,
  updateSalaryStructure,
} from '@/lib/api-payroll-salaries';

import { runPayrollAction } from './run-action';
import { salaryFailure } from './salary-failure';
import { parseSalaryChange, parseStructure } from './salary-forms';
import type { SalaryFormState } from './salary-state';

const SALARY_ACTION_BASE = {
  sessionPath: '/payroll/employees',
  permissions: ['payroll.salary.read', 'payroll.salary.write'] as const,
  forbiddenMessage: 'Your roles do not include changing salaries.',
};

export async function createStructureAction(
  _prev: SalaryFormState,
  form: FormData,
): Promise<SalaryFormState> {
  return runPayrollAction(form, {
    ...SALARY_ACTION_BASE,
    parse: parseStructure,
    run: (session, parsed, key) => createSalaryStructure(session, parsed.data, key),
    failure: (err) => salaryFailure(err, 'save'),
    revalidate: () => ['/payroll/structures'],
  });
}

export async function updateStructureAction(
  _prev: SalaryFormState,
  form: FormData,
): Promise<SalaryFormState> {
  return runPayrollAction(form, {
    ...SALARY_ACTION_BASE,
    parse: parseStructure,
    validate: (parsed, key) =>
      parsed.id === null
        ? { key, error: 'This form is incomplete. Reload the page and try again.', reload: true }
        : null,
    run: (session, parsed, key) => updateSalaryStructure(session, parsed.id!, parsed.data, key),
    failure: (err) => salaryFailure(err, 'save'),
    revalidate: () => ['/payroll/structures'],
  });
}

export async function changeSalaryAction(
  _prev: SalaryFormState,
  form: FormData,
): Promise<SalaryFormState> {
  return runPayrollAction(form, {
    ...SALARY_ACTION_BASE,
    parse: parseSalaryChange,
    run: (session, parsed, key) =>
      changeEmployeeSalary(session, parsed.employeeId, parsed.data, key),
    failure: (err) => salaryFailure(err, 'change'),
    revalidate: (parsed) => [`/payroll/employees/${parsed.employeeId}`, '/payroll/employees'],
  });
}
