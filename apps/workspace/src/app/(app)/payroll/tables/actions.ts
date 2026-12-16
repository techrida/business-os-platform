'use server';

import { SavePayrollTableBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { savePayrollTable } from '@/lib/api-payroll';
import { requireStaffSession } from '@/lib/bff';

import { payrollFailure } from '../_lib/failure';
import { parseNameValueLines } from '../_lib/params';
import type { PayrollFormState } from '../_lib/state';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function fieldsFrom(
  issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }>,
): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    let path = issue.path.map((part) => String(part)).join('.');
    if (path.startsWith('rows.')) path = 'rows';
    const key = path === '' ? 'form' : path;
    if (!(key in fields)) fields[key] = issue.message;
  }
  return fields;
}

export async function saveTableAction(
  _prev: PayrollFormState,
  form: FormData,
): Promise<PayrollFormState> {
  const session = await requireStaffSession('/payroll/tables');
  const dimension = parseNameValueLines(text(form, 'dimension'));
  if (!dimension.ok) {
    return {
      status: 'error',
      message: 'Check the apply-to lines.',
      fields: { dimension: `Line ${dimension.line}: write name = value` },
    };
  }
  let rows: unknown;
  try {
    rows = JSON.parse(text(form, 'rows')) as unknown;
  } catch {
    return {
      status: 'error',
      message: 'Check the bands.',
      fields: { rows: 'The bands could not be read' },
    };
  }
  const parsed = SavePayrollTableBodySchema.safeParse({
    key: text(form, 'key'),
    effectiveFrom: text(form, 'effectiveFrom'),
    dimension: dimension.value,
    rows,
  });
  if (!parsed.success) {
    return {
      status: 'error',
      message: 'Check the fields.',
      fields: fieldsFrom(parsed.error.issues),
    };
  }
  try {
    await savePayrollTable(session, parsed.data, text(form, 'idempotencyKey'));
    revalidatePath('/payroll/tables');
    return {
      status: 'done',
      message: `Table ${parsed.data.key} saved from ${parsed.data.effectiveFrom}.`,
    };
  } catch (error) {
    return payrollFailure(error);
  }
}
