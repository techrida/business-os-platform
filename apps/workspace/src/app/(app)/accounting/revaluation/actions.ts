'use server';

import { CreateFxRevaluationBodySchema, ErrorBodySchema, VersionBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { randomUUID } from 'node:crypto';

import { createFxRevaluation, submitFxRevaluation } from '@/lib/api-fx';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';

import type { ActionState } from '../../sales-orders/_lib/state';

const PATH = '/accounting/revaluation';
const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function failure(error: unknown): string {
  if (error instanceof ApiError) {
    const parsed = ErrorBodySchema.safeParse(error.body);
    if (parsed.success) {
      const { code, message, details } = parsed.data.error;
      if (code === 'FX_RATE_MISSING' && typeof details?.currencies === 'string') {
        return `${message} Missing: ${details.currencies}.`;
      }
      return message;
    }
  }
  return 'The revaluation could not be saved. Try again in a moment.';
}

export async function createRevaluationAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = text(form, 'idempotencyKey');
  const session = await requireStaffSession(PATH);
  const parsed = CreateFxRevaluationBodySchema.safeParse({
    fiscalPeriodId: text(form, 'fiscalPeriodId'),
  });
  if (!parsed.success) return { key, error: 'Choose a period that has ended.' };
  let id: string;
  try {
    id = (await createFxRevaluation(session, parsed.data.fiscalPeriodId, key)).id;
  } catch (error) {
    return { key: randomUUID(), error: failure(error) };
  }
  revalidatePath(PATH);
  redirect(`${PATH}/${encodeURIComponent(id)}`);
}

export async function submitRevaluationAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = text(form, 'id');
  const key = text(form, 'idempotencyKey');
  const version = Number(text(form, 'expectedVersion'));
  const parsed = VersionBodySchema.safeParse({ expectedVersion: version });
  if (!parsed.success) return { key, error: 'Reload this revaluation and try again.' };
  const session = await requireStaffSession(`${PATH}/${id}`);
  try {
    await submitFxRevaluation(session, id, parsed.data.expectedVersion, key);
  } catch (error) {
    return { key: randomUUID(), error: failure(error) };
  }
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${id}`);
  return { key: randomUUID(), done: true };
}
