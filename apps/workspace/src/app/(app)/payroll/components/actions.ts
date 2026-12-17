'use server';

import {
  CreateComponentVersionBodySchema,
  CreatePayrollComponentBodySchema,
  TestCalculationBodySchema,
  UpdatePayrollComponentBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import {
  addPayrollComponentVersion,
  createPayrollComponent,
  runTestCalculation,
  updatePayrollComponent,
} from '@/lib/api-payroll';
import { requireStaffSession } from '@/lib/bff';

import { payrollFailure } from '../_lib/failure';
import { parseNameValueLines } from '../_lib/params';
import type { PayrollFormState } from '../_lib/state';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function tagsOf(form: FormData): string[] {
  return text(form, 'tags')
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '');
}

function fieldsFrom(
  issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }>,
): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    let path = issue.path.map((part) => String(part)).join('.');
    if (path.startsWith('version.')) path = path.slice('version.'.length);
    if (path.startsWith('amounts.')) path = 'amounts';
    if (path.startsWith('inputs.')) path = 'inputs';
    const key = path === '' ? 'form' : path;
    if (!(key in fields)) fields[key] = issue.message;
  }
  return fields;
}

export async function createComponentAction(
  _prev: PayrollFormState,
  form: FormData,
): Promise<PayrollFormState> {
  const session = await requireStaffSession('/payroll/components');
  const params = parseNameValueLines(text(form, 'params'));
  if (!params.ok) {
    return {
      status: 'error',
      message: 'Check the parameters.',
      fields: { params: `Line ${params.line}: write name = value` },
    };
  }
  const formula = text(form, 'formula');
  const parsed = CreatePayrollComponentBodySchema.safeParse({
    code: text(form, 'code'),
    name: text(form, 'name'),
    kind: text(form, 'kind'),
    calc: text(form, 'calc'),
    tags: tagsOf(form),
    sort: Number(text(form, 'sort')),
    version: {
      effectiveFrom: text(form, 'effectiveFrom'),
      ...(formula.trim() === '' ? {} : { formula }),
      params: params.value,
    },
  });
  if (!parsed.success) {
    return {
      status: 'error',
      message: 'Check the fields.',
      fields: fieldsFrom(parsed.error.issues),
    };
  }
  try {
    const created = await createPayrollComponent(
      session,
      parsed.data,
      text(form, 'idempotencyKey'),
    );
    revalidatePath('/payroll/components');
    return { status: 'done', message: `${created.code} added.` };
  } catch (error) {
    return payrollFailure(error);
  }
}

export async function updateComponentAction(
  _prev: PayrollFormState,
  form: FormData,
): Promise<PayrollFormState> {
  const session = await requireStaffSession('/payroll/components');
  const status = text(form, 'status');
  const parsed = UpdatePayrollComponentBodySchema.safeParse({
    expectedVersion: Number(text(form, 'expectedVersion')),
    component: {
      name: text(form, 'name'),
      tags: tagsOf(form),
      sort: Number(text(form, 'sort')),
      ...(status === '' ? {} : { status }),
    },
  });
  if (!parsed.success) {
    return {
      status: 'error',
      message: 'Check the fields.',
      fields: fieldsFrom(parsed.error.issues),
    };
  }
  try {
    await updatePayrollComponent(
      session,
      text(form, 'componentId'),
      parsed.data,
      text(form, 'idempotencyKey'),
    );
    revalidatePath('/payroll/components');
    return { status: 'done', message: 'Saved.' };
  } catch (error) {
    return payrollFailure(error);
  }
}

export async function addVersionAction(
  _prev: PayrollFormState,
  form: FormData,
): Promise<PayrollFormState> {
  const session = await requireStaffSession('/payroll/components');
  const params = parseNameValueLines(text(form, 'params'));
  if (!params.ok) {
    return {
      status: 'error',
      message: 'Check the parameters.',
      fields: { params: `Line ${params.line}: write name = value` },
    };
  }
  const formula = text(form, 'formula');
  const parsed = CreateComponentVersionBodySchema.safeParse({
    effectiveFrom: text(form, 'effectiveFrom'),
    ...(formula.trim() === '' ? {} : { formula }),
    params: params.value,
  });
  if (!parsed.success) {
    return {
      status: 'error',
      message: 'Check the fields.',
      fields: fieldsFrom(parsed.error.issues),
    };
  }
  try {
    await addPayrollComponentVersion(
      session,
      text(form, 'componentId'),
      parsed.data,
      text(form, 'idempotencyKey'),
    );
    revalidatePath('/payroll/components');
    return { status: 'done', message: 'New version saved.' };
  } catch (error) {
    return payrollFailure(error);
  }
}

export async function testCalculationAction(
  _prev: PayrollFormState,
  form: FormData,
): Promise<PayrollFormState> {
  const session = await requireStaffSession('/payroll/components');
  const amounts: { componentId: string; amount: string }[] = [];
  const inputs: Record<string, string> = {};
  for (const [name, value] of form.entries()) {
    if (typeof value !== 'string' || value.trim() === '') continue;
    if (name.startsWith('amount.')) {
      amounts.push({ componentId: name.slice('amount.'.length), amount: value.trim() });
    } else if (name.startsWith('input.')) {
      inputs[name.slice('input.'.length)] = value.trim();
    }
  }
  const parsed = TestCalculationBodySchema.safeParse({
    asOf: text(form, 'asOf'),
    amounts,
    inputs,
  });
  if (!parsed.success) {
    return {
      status: 'error',
      message: 'Check the fields.',
      fields: fieldsFrom(parsed.error.issues),
    };
  }
  try {
    const result = await runTestCalculation(session, parsed.data);
    return { status: 'calculated', result };
  } catch (error) {
    return payrollFailure(error);
  }
}
