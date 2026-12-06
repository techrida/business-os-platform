'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import {
  createGlAccount,
  loadGlChartTemplate,
  retireGlAccount,
  setGlAccountLinks,
  setGlAccountRoles,
  updateGlAccount,
  withdrawGlConfigChange,
  type GlWrite,
} from '@/lib/api-gl';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { glFailure, type GlOp } from './_lib/failure';
import {
  parseCreateAccount,
  parseLinks,
  parseRetireAccount,
  parseRoles,
  parseUpdateAccount,
} from './_lib/forms';
import type { GlFormState } from './_lib/state';

/**
 * Server actions of the chart of accounts page. Each one asks `requireStaffSession` first, checks the live
 * `gl.account.write` grant (the API still decides every call), validates with the contract schemas, and words any
 * refusal through `glFailure`. A write applies at once while the books are in setup, or is stored for a second Finance
 * person from trial on (`pending`). No redirect: `TransactionFormDialog` closes and refreshes the page.
 *
 * Idempotency: a definite answer (a 4xx other than the "still in progress" 409) rotates the key; a timeout, a 5xx or
 * the in-progress 409 keeps it, so the first request is replayed instead of a second one being made.
 */

const PAGE = '/accounting/accounts';
const NO_WRITE = 'Your roles do not include changing the chart of accounts.';
const INCOMPLETE = 'This form is incomplete. Reload the page and try again.';

type Parse<T> = (
  form: FormData,
) => ({ ok: true } & T) | { ok: false; errors: Record<string, string> };

async function write<T>(
  form: FormData,
  op: GlOp,
  parse: Parse<T>,
  send: (session: Session, parsed: T, key: string) => Promise<GlWrite<unknown> | undefined>,
): Promise<GlFormState> {
  const session = await requireStaffSession(PAGE);
  const key = keyOf(form);
  const can = await getPermissionCheck(session);
  if (!can('gl.account.write')) return { key, error: NO_WRITE };
  const parsed = parse(form);
  if (!parsed.ok) {
    // A broken hidden id or version is not something the person can fix in the form.
    if (parsed.errors.id !== undefined || parsed.errors.expectedVersion !== undefined) {
      return { key, error: INCOMPLETE, reload: true };
    }
    return { key, errors: parsed.errors };
  }
  let result: GlWrite<unknown> | undefined;
  try {
    result = await send(session, parsed, key);
  } catch (err) {
    const failure = glFailure(err, op);
    return {
      key: nextKey(err, key),
      error: failure.message,
      ...(failure.reload ? { reload: true } : {}),
    };
  }
  revalidatePath(PAGE);
  return { key: randomUUID(), done: true, pending: result?.status === 'pending' };
}

const always: Parse<object> = () => ({ ok: true });

export async function createGlAccountAction(
  _prev: GlFormState,
  form: FormData,
): Promise<GlFormState> {
  return write(form, 'save', parseCreateAccount, (session, { data }, key) =>
    createGlAccount(session, data, key),
  );
}

export async function updateGlAccountAction(
  _prev: GlFormState,
  form: FormData,
): Promise<GlFormState> {
  return write(form, 'save', parseUpdateAccount, (session, { id, data }, key) =>
    updateGlAccount(session, id, data, key),
  );
}

export async function retireGlAccountAction(
  _prev: GlFormState,
  form: FormData,
): Promise<GlFormState> {
  return write(form, 'save', parseRetireAccount, (session, { id, data }, key) =>
    retireGlAccount(session, id, data, key),
  );
}

export async function loadDefaultChartAction(
  _prev: GlFormState,
  form: FormData,
): Promise<GlFormState> {
  return write(form, 'save', always, (session, _parsed, key) => loadGlChartTemplate(session, key));
}

export async function setGlAccountRolesAction(
  _prev: GlFormState,
  form: FormData,
): Promise<GlFormState> {
  return write(form, 'save', parseRoles, (session, { data }, key) =>
    setGlAccountRoles(session, data, key),
  );
}

export async function setGlAccountLinksAction(
  _prev: GlFormState,
  form: FormData,
): Promise<GlFormState> {
  return write(form, 'save', parseLinks, (session, { data }, key) =>
    setGlAccountLinks(session, data, key),
  );
}

function withdrawTarget(
  form: FormData,
):
  | { ok: true; id: string; expectedVersion: number }
  | { ok: false; errors: Record<string, string> } {
  const id = form.get('id');
  const version = Number(form.get('expectedVersion'));
  return typeof id === 'string' && isGuid(id) && Number.isInteger(version) && version >= 1
    ? { ok: true, id, expectedVersion: version }
    : { ok: false, errors: { id: INCOMPLETE } };
}

export async function withdrawGlConfigChangeAction(
  _prev: GlFormState,
  form: FormData,
): Promise<GlFormState> {
  return write(form, 'withdraw', withdrawTarget, async (session, { id, expectedVersion }, key) => {
    await withdrawGlConfigChange(session, id, expectedVersion, key);
    return undefined;
  });
}
