'use server';

import { randomUUID } from 'node:crypto';

import { ErrorBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { nextKey } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import {
  createVendorReturn,
  dispatchVendorReturn,
  settleVendorReturn,
} from '@/lib/api-stock-returns';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { returnFailure } from './_lib/failure';
import { NO_RETURN_ACCESS, RETURNS_PATH } from './_lib/model';
import { parseVendorReturnForm } from './_lib/vendor-forms';
import type { ReturnActionState } from './actions';

const directCodeError = (err: unknown): string | null => {
  if (!(err instanceof ApiError)) return null;
  const parsed = ErrorBodySchema.safeParse(err.body);
  if (!parsed.success) return null;
  if (
    parsed.data.error.code !== 'stock_insufficient' &&
    parsed.data.error.code !== 'item_not_stock'
  ) {
    return null;
  }
  return parsed.data.error.message;
};

function refused(key: string, err: unknown): ReturnActionState {
  const direct = directCodeError(err);
  if (direct !== null) return { key: nextKey(err, key), error: direct };
  const failure = returnFailure(err, 'save');
  return {
    key: nextKey(err, key),
    error: failure.message,
    ...(failure.reload ? { reload: true } : {}),
  };
}

const detailPath = (id: string) => `${RETURNS_PATH}/${encodeURIComponent(id)}`;

export async function createVendorReturnAction(
  prev: ReturnActionState,
  form: FormData,
): Promise<ReturnActionState> {
  const session = await requireStaffSession(RETURNS_PATH);
  const allowed = await getPermissionCheck(session);
  if (!allowed('inventory.return.manage')) return { key: prev.key, error: NO_RETURN_ACCESS };
  const parsed = parseVendorReturnForm(form);
  if (!parsed.ok) return { key: prev.key, fieldErrors: parsed.fieldErrors };

  let created: { id: string };
  try {
    created = await createVendorReturn(session, parsed.body, prev.key);
  } catch (err) {
    return refused(prev.key, err);
  }
  revalidatePath(RETURNS_PATH);
  redirect(detailPath(created.id));
}

async function vendorCommand(
  id: string,
  key: string,
  permission: 'inventory.return.manage' | 'inventory.stock.move',
  work: (session: Awaited<ReturnType<typeof requireStaffSession>>) => Promise<unknown>,
  done: string,
): Promise<ReturnActionState> {
  if (!isGuid(id)) return { key, error: 'This form is incomplete. Reload the page and try again.' };
  const session = await requireStaffSession(detailPath(id));
  const allowed = await getPermissionCheck(session);
  if (!allowed(permission)) return { key, error: NO_RETURN_ACCESS };
  try {
    await work(session);
  } catch (err) {
    return refused(key, err);
  }
  revalidatePath(detailPath(id));
  return { key: randomUUID(), done };
}

export async function dispatchVendorReturnAction(
  id: string,
  version: number,
  dispatchedOn: string,
  key: string,
): Promise<ReturnActionState> {
  return vendorCommand(
    id,
    key,
    'inventory.stock.move',
    (session) => dispatchVendorReturn(session, id, { expectedVersion: version, dispatchedOn }, key),
    'Dispatched to the vendor',
  );
}

export async function settleVendorReturnAction(
  id: string,
  version: number,
  choice: { creditDocumentId: string } | { replacementReceiptId: string },
  key: string,
): Promise<ReturnActionState> {
  return vendorCommand(
    id,
    key,
    'inventory.return.manage',
    (session) => settleVendorReturn(session, id, { expectedVersion: version, ...choice }, key),
    'Return settled',
  );
}
