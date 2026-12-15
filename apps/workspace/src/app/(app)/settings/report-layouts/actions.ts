'use server';

import { ErrorBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { createReportLayout } from '@/lib/api-gl-reports';
import { getPermissionCheck } from '@/lib/live-permissions';

import { describeError } from '../../admin-errors';
import type { ActionState } from '../../action-state';
import { requireSection } from '../../guard';

const PATH = '/settings/report-layouts';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function keyOf(value: string): string {
  return z.string().uuid().safeParse(value).success ? value : crypto.randomUUID();
}

function errorMessage(error: unknown, action: string): string {
  if (typeof error !== 'object' || error === null || !('body' in error)) {
    return describeError(error, action);
  }
  const parsed = ErrorBodySchema.safeParse(error.body);
  if (!parsed.success) return describeError(error, action);
  const { code, details } = parsed.data.error;
  if (code === 'report_layout_unmapped_accounts') {
    return `Some accounts are on no line of the layout: ${String(details?.codes ?? '')}.`;
  }
  if (code === 'report_layout_invalid') {
    const lineNo = details?.lineNo;
    const problem = details?.problem;
    if (typeof lineNo === 'number' && typeof problem === 'string')
      return `The layout is not valid. Line ${lineNo}: ${problem}`;
    const codes = details?.codes;
    if (typeof codes === 'string') return `The layout is not valid. ${codes}`;
  }
  return describeError(error, action);
}

function retryKey(error: unknown, key: string): string {
  const status =
    typeof error === 'object' && error !== null && 'status' in error ? error.status : null;
  return typeof status === 'number' && status >= 400 && status < 500 ? crypto.randomUUID() : key;
}

function denied(): ActionState {
  return { status: 'error', message: "You don't have permission to change report layouts." };
}

export async function createLayoutAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const session = await requireSection('report-layouts');
  if (!(await getPermissionCheck(session))('settings.finance.write')) return denied();
  const key = keyOf(text(form, 'idempotencyKey'));
  const values = {
    kind: text(form, 'kind'),
    name: text(form, 'name'),
    copyFromId: text(form, 'copyFromId') || undefined,
  };
  const parsed = z
    .object({
      kind: z.enum(['profit_and_loss', 'balance_sheet', 'cash_flow']),
      name: z.string().trim().min(1).max(120),
      copyFromId: z.string().uuid().optional(),
    })
    .safeParse(values);
  if (!parsed.success) {
    return {
      status: 'error',
      message: 'Enter a name and choose a valid starting layout.',
      fields: { ...values, idempotencyKey: key },
    };
  }

  let created: Awaited<ReturnType<typeof createReportLayout>>;
  try {
    created = await createReportLayout(session, parsed.data, key);
  } catch (error) {
    return {
      status: 'error',
      message: errorMessage(error, 'create report layouts'),
      fields: { ...values, idempotencyKey: retryKey(error, key) },
    };
  }
  revalidatePath(PATH);
  redirect(`${PATH}?layout=${created.id}`);
}
