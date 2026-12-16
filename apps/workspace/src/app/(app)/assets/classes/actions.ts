'use server';
import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { createAssetClass, retireAssetClass, updateAssetClass } from '@/lib/api-assets';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { ApiError } from '@/lib/api';
import { assetFailure, readClassForm, readClassUpdateForm, type ActionState } from '../_lib/model';
async function editor() {
  const session = await requireStaffSession('/assets/classes');
  return { session, allowed: hasGrant(await getGrants(session), 'asset.write') };
}
export async function createAssetClassAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const { session, allowed } = await editor();
  if (!allowed)
    return { status: 'error', message: 'Your roles do not let you change asset classes.' };
  const p = readClassForm(form);
  if (!p.ok) return { status: 'invalid', errors: p.errors };
  try {
    await createAssetClass(session, p.body, randomUUID());
    revalidatePath('/assets/classes');
    return { status: 'done' };
  } catch (e) {
    if (e instanceof ApiError) return { status: 'error', message: assetFailure(e) };
    throw e;
  }
}
export async function updateAssetClassAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const { session, allowed } = await editor();
  if (!allowed)
    return { status: 'error', message: 'Your roles do not let you change asset classes.' };
  const p = readClassUpdateForm(form);
  if (!p.ok) return { status: 'invalid', errors: p.errors };
  const idValue = form.get('id');
  const id = typeof idValue === 'string' ? idValue : '';
  try {
    await updateAssetClass(session, id, p.body, randomUUID());
    revalidatePath('/assets/classes');
    return { status: 'done' };
  } catch (e) {
    if (e instanceof ApiError) return { status: 'error', message: assetFailure(e) };
    throw e;
  }
}
export async function retireAssetClassAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const { session, allowed } = await editor();
  if (!allowed)
    return { status: 'error', message: 'Your roles do not let you change asset classes.' };
  const idValue = form.get('id');
  const id = typeof idValue === 'string' ? idValue : '';
  try {
    await retireAssetClass(
      session,
      id,
      { expectedVersion: Number(form.get('expectedVersion')) },
      randomUUID(),
    );
    revalidatePath('/assets/classes');
    return { status: 'done' };
  } catch (e) {
    if (e instanceof ApiError) return { status: 'error', message: assetFailure(e) };
    throw e;
  }
}
