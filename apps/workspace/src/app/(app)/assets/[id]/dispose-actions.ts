'use server';

import { randomUUID } from 'node:crypto';
import { DisposeAssetBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { disposeAsset } from '@/lib/api-asset-depreciation';

import type { DepreciationActionState } from '../depreciation/actions';

const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === 'string' ? value.trim() : '';
};

export async function disposeAssetAction(
  _previous: DepreciationActionState,
  form: FormData,
): Promise<DepreciationActionState> {
  const assetId = text(form, 'assetId');
  const session = await requireStaffSession(`/assets/${assetId}`);
  if (!hasGrant(await getGrants(session), 'asset.depreciate')) {
    return { key: randomUUID(), error: 'Your roles do not let you dispose of assets.' };
  }
  const kind = text(form, 'kind');
  const value = {
    expectedVersion: Number(text(form, 'expectedVersion')),
    disposedOn: text(form, 'disposedOn'),
    kind,
    proceeds: kind === 'sale' ? text(form, 'proceeds') : '0.00',
    ...(kind === 'sale' && text(form, 'proceedsBankAccountId')
      ? { proceedsBankAccountId: text(form, 'proceedsBankAccountId') }
      : {}),
  };
  const parsed = DisposeAssetBodySchema.safeParse(value);
  const key = text(form, 'idempotencyKey') || randomUUID();
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues)
      errors[String(issue.path[0] ?? 'form')] = issue.message;
    return { key, errors };
  }
  try {
    await disposeAsset(session, assetId, parsed.data, key);
    revalidatePath(`/assets/${assetId}`);
    redirect(`/assets/${assetId}`);
  } catch (error) {
    if (error instanceof ApiError) return { key: randomUUID(), error: error.message };
    throw error;
  }
}
