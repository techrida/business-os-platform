'use server';
import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { activateAsset, assignAsset, updateAsset } from '@/lib/api-assets';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import {
  assetFailure,
  readActivateForm,
  readAssignForm,
  readEditForm,
  type ActionState,
} from '../_lib/model';
async function allowed(id: string) {
  const session = await requireStaffSession(`/assets/${id}`);
  return { session, yes: hasGrant(await getGrants(session), 'asset.write') };
}
function done(id: string) {
  revalidatePath(`/assets/${id}`);
  revalidatePath('/assets');
  return { status: 'done' } as const;
}
export async function assignAssetAction(_s: ActionState, f: FormData): Promise<ActionState> {
  const idValue = f.get('id');
  const id = typeof idValue === 'string' ? idValue : '';
  const { session, yes } = await allowed(id);
  if (!yes) return { status: 'error', message: 'Your roles do not let you change assets.' };
  const p = readAssignForm(f);
  if (!p.ok) return { status: 'invalid', errors: p.errors };
  try {
    await assignAsset(session, id, p.body, randomUUID());
    return done(id);
  } catch (e) {
    if (e instanceof ApiError) return { status: 'error', message: assetFailure(e) };
    throw e;
  }
}
export async function activateAssetAction(_s: ActionState, f: FormData): Promise<ActionState> {
  const idValue = f.get('id');
  const id = typeof idValue === 'string' ? idValue : '';
  const { session, yes } = await allowed(id);
  if (!yes) return { status: 'error', message: 'Your roles do not let you change assets.' };
  const p = readActivateForm(f);
  if (!p.ok) return { status: 'invalid', errors: p.errors };
  try {
    await activateAsset(session, id, p.body, randomUUID());
    return done(id);
  } catch (e) {
    if (e instanceof ApiError) return { status: 'error', message: assetFailure(e) };
    throw e;
  }
}
export async function updateAssetAction(_s: ActionState, f: FormData): Promise<ActionState> {
  const idValue = f.get('id');
  const id = typeof idValue === 'string' ? idValue : '';
  const { session, yes } = await allowed(id);
  if (!yes) return { status: 'error', message: 'Your roles do not let you change assets.' };
  const p = readEditForm(f);
  if (!p.ok) return { status: 'invalid', errors: p.errors };
  try {
    await updateAsset(session, id, p.body, randomUUID());
    return done(id);
  } catch (e) {
    if (e instanceof ApiError) return { status: 'error', message: assetFailure(e) };
    throw e;
  }
}
