'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import {
  changeEmployeeSalary,
  createSalaryStructure,
  updateSalaryStructure,
} from '@/lib/api-payroll-salaries';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { salaryFailure } from './salary-failure';
import { parseSalaryChange, parseStructure } from './salary-forms';
import type { SalaryFormState } from './salary-state';

const NO_CHANGE = 'Your roles do not include changing salaries.';

async function allowedToChange() {
  const session = await requireStaffSession('/payroll/employees');
  const allowed = await getPermissionCheck(session);
  return {
    session,
    canChange: allowed('payroll.salary.read') && allowed('payroll.salary.write'),
  };
}

export async function createStructureAction(
  _prev: SalaryFormState,
  form: FormData,
): Promise<SalaryFormState> {
  const key = keyOf(form);
  const { session, canChange } = await allowedToChange();
  if (!canChange) return { key, error: NO_CHANGE };
  const parsed = parseStructure(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await createSalaryStructure(session, parsed.data, key);
  } catch (err) {
    const f = salaryFailure(err, 'save');
    return { key: nextKey(err, key), error: f.message, ...(f.reload ? { reload: true } : {}) };
  }
  revalidatePath('/payroll/structures');
  return { key: randomUUID(), done: true };
}

export async function updateStructureAction(
  _prev: SalaryFormState,
  form: FormData,
): Promise<SalaryFormState> {
  const key = keyOf(form);
  const { session, canChange } = await allowedToChange();
  if (!canChange) return { key, error: NO_CHANGE };
  const parsed = parseStructure(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  if (parsed.id === null) {
    return { key, error: 'This form is incomplete. Reload the page and try again.', reload: true };
  }
  try {
    await updateSalaryStructure(session, parsed.id, parsed.data, key);
  } catch (err) {
    const f = salaryFailure(err, 'save');
    return { key: nextKey(err, key), error: f.message, ...(f.reload ? { reload: true } : {}) };
  }
  revalidatePath('/payroll/structures');
  return { key: randomUUID(), done: true };
}

export async function changeSalaryAction(
  _prev: SalaryFormState,
  form: FormData,
): Promise<SalaryFormState> {
  const key = keyOf(form);
  const { session, canChange } = await allowedToChange();
  if (!canChange) return { key, error: NO_CHANGE };
  const parsed = parseSalaryChange(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  try {
    await changeEmployeeSalary(session, parsed.employeeId, parsed.data, key);
  } catch (err) {
    const f = salaryFailure(err, 'change');
    return { key: nextKey(err, key), error: f.message, ...(f.reload ? { reload: true } : {}) };
  }
  revalidatePath(`/payroll/employees/${parsed.employeeId}`);
  revalidatePath('/payroll/employees');
  return { key: randomUUID(), done: true };
}
