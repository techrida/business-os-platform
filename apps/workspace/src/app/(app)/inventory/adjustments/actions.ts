'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import {
  createStockAdjustment,
  discardStockAdjustment,
  removeStockAdjustmentFile,
  submitStockAdjustment,
  updateStockAdjustment,
} from '@/lib/api-stock-adjustments';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { adjustmentFailure, NO_ADJUSTMENT_WRITE } from './_lib/failure';
import { parseAdjustmentForm } from './_lib/forms';
import { ADJUSTMENTS_PATH } from './_lib/model';

/**
 * Server actions for the stock adjustment screens. Each one asks `requireStaffSession` first,
 * checks the live permission it needs, validates with the contracts' schema, and words any refusal
 * for a person through `adjustmentFailure`. The browser never sees the API URL or a token.
 *
 * Idempotency: every write carries the key the form submitted. A definite answer (a 4xx other than
 * the "still in progress" 409) rotates it, so the next try is a new decision. A timeout, a 5xx or
 * the in-progress 409 keeps it, so the first request is replayed instead of a second one made.
 * Quantities and money pass through as the text the person typed; the server is the gate.
 */

const PERMISSION = 'inventory.adjustment.request';
const INCOMPLETE = 'This form is incomplete. Reload the page and try again.';

export interface AdjustmentFormState {
  key: string;
  error?: string;
  fieldErrors?: Record<string, string>;
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/**
 * The `expectedVersion` the person was looking at. Every change to an existing adjustment sends it,
 * so a missing or bad one means the form is not ours and is refused rather than sent without the
 * lost-update guard.
 */
function versionOf(form: FormData): number | 'bad' {
  const raw = text(form, 'expectedVersion');
  const n = Number(raw);
  return raw !== '' && Number.isInteger(n) && n >= 1 ? n : 'bad';
}

const detailPath = (id: string) => `${ADJUSTMENTS_PATH}/${encodeURIComponent(id)}`;

// ---------------------------------------------------------------------------------------------
// Drafts: create and edit
// ---------------------------------------------------------------------------------------------

export async function createAdjustmentAction(
  _prev: AdjustmentFormState,
  form: FormData,
): Promise<AdjustmentFormState> {
  const session = await requireStaffSession(ADJUSTMENTS_PATH + '/new');
  const key = keyOf(form);
  const allowed = await getPermissionCheck(session);
  if (!allowed(PERMISSION)) return { key, error: NO_ADJUSTMENT_WRITE };
  const parsed = parseAdjustmentForm(form);
  if (!parsed.ok) return { key, fieldErrors: parsed.fieldErrors };

  let id: string;
  try {
    id = (await createStockAdjustment(session, parsed.body, key)).id;
  } catch (err) {
    return { key: nextKey(err, key), error: adjustmentFailure(err) };
  }
  revalidatePath(ADJUSTMENTS_PATH);
  // `redirect` throws, so it stays outside the try block.
  redirect(detailPath(id));
}

export async function updateAdjustmentAction(
  _prev: AdjustmentFormState,
  form: FormData,
): Promise<AdjustmentFormState> {
  const id = text(form, 'adjustmentId');
  const key = keyOf(form);
  const seen = versionOf(form);
  if (!isGuid(id) || seen === 'bad') return { key, error: INCOMPLETE };
  const session = await requireStaffSession(detailPath(id));
  const allowed = await getPermissionCheck(session);
  if (!allowed(PERMISSION)) return { key, error: NO_ADJUSTMENT_WRITE };
  const parsed = parseAdjustmentForm(form);
  if (!parsed.ok) return { key, fieldErrors: parsed.fieldErrors };

  try {
    await updateStockAdjustment(session, id, { ...parsed.body, expectedVersion: seen }, key);
  } catch (err) {
    return { key: nextKey(err, key), error: adjustmentFailure(err) };
  }
  revalidatePath(ADJUSTMENTS_PATH);
  revalidatePath(detailPath(id));
  redirect(detailPath(id));
}

// ---------------------------------------------------------------------------------------------
// The detail page's buttons
// ---------------------------------------------------------------------------------------------

async function runCommand(form: FormData, op: 'submit' | 'discard'): Promise<AdjustmentFormState> {
  const id = text(form, 'adjustmentId');
  const key = keyOf(form);
  const seen = versionOf(form);
  if (!isGuid(id) || seen === 'bad') return { key, error: INCOMPLETE };
  const session = await requireStaffSession(detailPath(id));
  const allowed = await getPermissionCheck(session);
  if (!allowed(PERMISSION)) return { key, error: NO_ADJUSTMENT_WRITE };

  try {
    if (op === 'submit') await submitStockAdjustment(session, id, { expectedVersion: seen }, key);
    else await discardStockAdjustment(session, id, { expectedVersion: seen }, key);
  } catch (err) {
    return { key: nextKey(err, key), error: adjustmentFailure(err) };
  }
  revalidatePath(ADJUSTMENTS_PATH);
  revalidatePath(detailPath(id));
  return { key: randomUUID() };
}

export async function submitAdjustmentAction(
  _prev: AdjustmentFormState,
  form: FormData,
): Promise<AdjustmentFormState> {
  return runCommand(form, 'submit');
}

export async function discardAdjustmentAction(
  _prev: AdjustmentFormState,
  form: FormData,
): Promise<AdjustmentFormState> {
  return runCommand(form, 'discard');
}

// ---------------------------------------------------------------------------------------------
// Evidence files (unit S32): removing one from the adjustment
// ---------------------------------------------------------------------------------------------

export async function removeAdjustmentFileAction(
  _prev: AdjustmentFormState,
  form: FormData,
): Promise<AdjustmentFormState> {
  const id = text(form, 'adjustmentId');
  const documentId = text(form, 'documentId');
  const key = keyOf(form);
  if (!isGuid(id) || !isGuid(documentId)) return { key, error: INCOMPLETE };
  const session = await requireStaffSession(detailPath(id));
  const allowed = await getPermissionCheck(session);
  if (!allowed(PERMISSION)) return { key, error: NO_ADJUSTMENT_WRITE };

  try {
    await removeStockAdjustmentFile(session, id, documentId, key);
  } catch (err) {
    return { key: nextKey(err, key), error: adjustmentFailure(err) };
  }
  revalidatePath(detailPath(id));
  return { key: randomUUID() };
}
