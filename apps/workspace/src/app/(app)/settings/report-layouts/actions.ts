'use server';

import { ErrorBodySchema, SaveReportLayoutLineSchema, VersionBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { activateReportLayout, createReportLayout, saveReportLayout } from '@/lib/api-gl-reports';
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
  const copyFromId = text(form, 'copyFromId');
  const values = {
    kind: text(form, 'kind'),
    name: text(form, 'name'),
    copyFromId,
  };
  const input = {
    kind: values.kind,
    name: values.name,
    ...(copyFromId === '' ? {} : { copyFromId }),
  };
  const parsed = z
    .object({
      kind: z.enum(['profit_and_loss', 'balance_sheet', 'cash_flow']),
      name: z.string().trim().min(1).max(120),
      copyFromId: z.string().uuid().optional(),
    })
    .safeParse(input);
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

export async function saveLayoutAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const session = await requireSection('report-layouts');
  if (!(await getPermissionCheck(session))('settings.finance.write')) return denied();
  const key = keyOf(text(form, 'idempotencyKey'));
  const id = z.string().uuid().safeParse(text(form, 'id'));
  const expectedVersion = z.coerce
    .number()
    .int()
    .positive()
    .safeParse(text(form, 'expectedVersion'));
  let lines: unknown;
  try {
    lines = JSON.parse(text(form, 'lines'));
  } catch {
    return { status: 'error', message: 'The layout lines are not valid JSON.' };
  }
  const parsedLines = z.array(SaveReportLayoutLineSchema).max(200).safeParse(lines);
  const name = text(form, 'name');
  if (!id.success || !expectedVersion.success || !parsedLines.success || name.trim() === '') {
    return {
      status: 'error',
      message: 'Check the layout name and its lines.',
      fields: { id: text(form, 'id'), name, lines: text(form, 'lines'), idempotencyKey: key },
    };
  }

  let updated: Awaited<ReturnType<typeof saveReportLayout>>;
  try {
    updated = await saveReportLayout(
      session,
      id.data,
      { expectedVersion: expectedVersion.data, name, lines: parsedLines.data },
      key,
    );
  } catch (error) {
    return {
      status: 'error',
      message: errorMessage(error, 'save report layouts'),
      fields: {
        id: id.data,
        name,
        lines: text(form, 'lines'),
        idempotencyKey: retryKey(error, key),
      },
    };
  }
  revalidatePath(PATH);
  redirect(`${PATH}?layout=${updated.id}`);
}

export async function activateLayoutAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const session = await requireSection('report-layouts');
  if (!(await getPermissionCheck(session))('settings.finance.write')) return denied();
  const key = keyOf(text(form, 'idempotencyKey'));
  const id = z.string().uuid().safeParse(text(form, 'id'));
  const body = VersionBodySchema.safeParse({
    expectedVersion: Number(text(form, 'expectedVersion')),
  });
  if (!id.success || !body.success)
    return { status: 'error', message: 'Reload this layout and try again.' };

  let active: Awaited<ReturnType<typeof activateReportLayout>>;
  try {
    active = await activateReportLayout(session, id.data, body.data, key);
  } catch (error) {
    return {
      status: 'error',
      message: errorMessage(error, 'activate report layouts'),
      fields: {
        id: id.data,
        expectedVersion: text(form, 'expectedVersion'),
        idempotencyKey: retryKey(error, key),
      },
    };
  }
  revalidatePath(PATH);
  redirect(`${PATH}?layout=${active.id}`);
}
