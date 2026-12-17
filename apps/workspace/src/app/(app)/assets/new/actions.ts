'use server';
import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { createAsset } from '@/lib/api-assets';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { ApiError } from '@/lib/api';
import { assetFailure, readAssetForm, type ActionState } from '../_lib/model';
export async function createAssetAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  const session = await requireStaffSession('/assets/new');
  if (!hasGrant(await getGrants(session), 'asset.write'))
    return { status: 'error', message: 'Your roles do not let you add assets.' };
  const parsed = readAssetForm(_form);
  if (!parsed.ok) return { status: 'invalid', errors: parsed.errors };
  try {
    const created = await createAsset(session, parsed.body, randomUUID());
    redirect(`/assets/${created.id}`);
  } catch (e) {
    if (e instanceof ApiError) return { status: 'error', message: assetFailure(e) };
    throw e;
  }
}
