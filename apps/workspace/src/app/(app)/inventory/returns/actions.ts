'use server';

import { randomUUID } from 'node:crypto';

import type { StockReturnDisposition } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import {
  authoriseStockReturn,
  cancelStockReturn,
  createCustomerReturn,
  disposeStockReturnLine,
  linkStockReturnCredit,
  receiveCustomerReturn,
} from '@/lib/api-stock-returns';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { returnFailure } from './_lib/failure';
import { parseCustomerReturnForm } from './_lib/forms';
import { NO_RETURN_ACCESS, RETURNS_PATH } from './_lib/model';

/**
 * Server actions for the customer return screens. Each one asks `requireStaffSession` first,
 * checks the live permission it needs, validates, and words any refusal through `returnFailure`.
 * Every write carries its Idempotency-Key; a 4xx rotates it, anything else keeps it.
 */

export interface ReturnActionState {
  key: string;
  error?: string;
  fieldErrors?: Record<string, string>;
  done?: string;
  reload?: boolean;
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function refused(key: string, err: unknown): ReturnActionState {
  const failure = returnFailure(err, 'save');
  return {
    key: nextKey(err, key),
    error: failure.message,
    ...(failure.reload ? { reload: true } : {}),
  };
}

const detailPath = (id: string) => `${RETURNS_PATH}/${encodeURIComponent(id)}`;

export async function createCustomerReturnAction(
  _prev: ReturnActionState,
  form: FormData,
): Promise<ReturnActionState> {
  const key = keyOf(form);
  const session = await requireStaffSession(RETURNS_PATH + '/new');
  const allowed = await getPermissionCheck(session);
  if (!allowed('inventory.return.manage')) return { key, error: NO_RETURN_ACCESS };
  const parsed = parseCustomerReturnForm(form);
  if (!parsed.ok) return { key, fieldErrors: parsed.fieldErrors };

  let created: { id: string; version: number };
  try {
    created = await createCustomerReturn(session, parsed.body, key);
  } catch (err) {
    return refused(key, err);
  }
  if (text(form, 'intent') === 'authorise') {
    try {
      await authoriseStockReturn(
        session,
        created.id,
        { expectedVersion: created.version },
        randomUUID(),
      );
    } catch (err) {
      const failure = returnFailure(err, 'save');
      revalidatePath(RETURNS_PATH);
      redirect(`${detailPath(created.id)}?error=${encodeURIComponent(failure.message)}`);
    }
  }
  revalidatePath(RETURNS_PATH);
  redirect(detailPath(created.id));
}

async function returnCommand(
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

export async function authoriseReturnAction(
  id: string,
  version: number,
  key: string,
): Promise<ReturnActionState> {
  return returnCommand(
    id,
    key,
    'inventory.return.manage',
    (session) => authoriseStockReturn(session, id, { expectedVersion: version }, key),
    'Return authorised',
  );
}

export async function receiveReturnAction(
  id: string,
  version: number,
  receivedOn: string,
  key: string,
): Promise<ReturnActionState> {
  return returnCommand(
    id,
    key,
    'inventory.stock.move',
    (session) => receiveCustomerReturn(session, id, { expectedVersion: version, receivedOn }, key),
    'Goods received into quarantine',
  );
}

export async function cancelReturnAction(
  id: string,
  version: number,
  reason: string,
  key: string,
): Promise<ReturnActionState> {
  return returnCommand(
    id,
    key,
    'inventory.return.manage',
    (session) => cancelStockReturn(session, id, { expectedVersion: version, reason }, key),
    'Return cancelled',
  );
}

export async function disposeLineAction(
  id: string,
  lineId: string,
  version: number,
  disposition: StockReturnDisposition,
  toLocationId: string | null,
  key: string,
): Promise<ReturnActionState> {
  return returnCommand(
    id,
    key,
    'inventory.stock.move',
    (session) =>
      disposeStockReturnLine(
        session,
        id,
        lineId,
        {
          disposition,
          ...(toLocationId === null ? {} : { toLocationId }),
          expectedVersion: version,
        },
        key,
      ),
    'Decision saved',
  );
}

export async function linkCreditAction(
  id: string,
  version: number,
  creditDocumentId: string,
  key: string,
): Promise<ReturnActionState> {
  return returnCommand(
    id,
    key,
    'inventory.return.manage',
    (session) =>
      linkStockReturnCredit(session, id, { expectedVersion: version, creditDocumentId }, key),
    'Credit note linked',
  );
}
