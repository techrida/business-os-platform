'use server';

import { randomUUID } from 'node:crypto';
import {
  CreateDepreciationRunBodySchema,
  ReasonVersionBodySchema,
  VersionBodySchema,
} from '@bos/contracts';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';

import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import {
  createDepreciationRun,
  reverseDepreciationRun,
  submitDepreciationRun,
} from '@/lib/api-asset-depreciation';

export interface DepreciationActionState {
  key: string;
  errors?: Record<string, string>;
  error?: string;
  done?: boolean;
}

const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === 'string' ? value.trim() : '';
};

function fieldErrors(error: { issues: readonly { path: PropertyKey[]; message: string }[] }) {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) errors[String(issue.path[0] ?? 'form')] = issue.message;
  return errors;
}

export async function createRunAction(
  _previous: DepreciationActionState,
  form: FormData,
): Promise<DepreciationActionState> {
  const session = await requireStaffSession('/assets/depreciation');
  if (!hasGrant(await getGrants(session), 'asset.depreciate')) {
    return { key: randomUUID(), error: 'Your roles do not let you run depreciation.' };
  }
  const key = text(form, 'idempotencyKey') || randomUUID();
  const parsed = CreateDepreciationRunBodySchema.safeParse({
    fiscalPeriodId: text(form, 'fiscalPeriodId'),
    isTrial: false,
  });
  if (!parsed.success) return { key, errors: fieldErrors(parsed.error) };
  try {
    const run = await createDepreciationRun(session, parsed.data, key);
    redirect(`/assets/depreciation/${run.id}`);
  } catch (error) {
    if (error instanceof ApiError) return { key: randomUUID(), error: error.message };
    throw error;
  }
}

export async function submitRunAction(
  _previous: DepreciationActionState,
  form: FormData,
): Promise<DepreciationActionState> {
  const id = text(form, 'id');
  const session = await requireStaffSession(`/assets/depreciation/${id}`);
  if (!hasGrant(await getGrants(session), 'asset.depreciate')) {
    return { key: randomUUID(), error: 'Your roles do not let you submit this run.' };
  }
  const key = text(form, 'idempotencyKey') || randomUUID();
  const parsed = VersionBodySchema.safeParse({
    expectedVersion: Number(text(form, 'expectedVersion')),
  });
  if (!parsed.success) return { key, errors: fieldErrors(parsed.error) };
  try {
    await submitDepreciationRun(session, id, parsed.data, key);
    revalidatePath(`/assets/depreciation/${id}`);
    return { key: randomUUID(), done: true };
  } catch (error) {
    if (error instanceof ApiError) return { key: randomUUID(), error: error.message };
    throw error;
  }
}

export async function reverseRunAction(
  _previous: DepreciationActionState,
  form: FormData,
): Promise<DepreciationActionState> {
  const id = text(form, 'id');
  const session = await requireStaffSession(`/assets/depreciation/${id}`);
  if (!hasGrant(await getGrants(session), 'asset.depreciate')) {
    return { key: randomUUID(), error: 'Your roles do not let you reverse this run.' };
  }
  const key = text(form, 'idempotencyKey') || randomUUID();
  const parsed = ReasonVersionBodySchema.safeParse({
    expectedVersion: Number(text(form, 'expectedVersion')),
    reason: text(form, 'reason'),
  });
  if (!parsed.success) return { key, errors: fieldErrors(parsed.error) };
  try {
    await reverseDepreciationRun(session, id, parsed.data, key);
    revalidatePath(`/assets/depreciation/${id}`);
    return { key: randomUUID(), done: true };
  } catch (error) {
    if (error instanceof ApiError) return { key: randomUUID(), error: error.message };
    throw error;
  }
}
