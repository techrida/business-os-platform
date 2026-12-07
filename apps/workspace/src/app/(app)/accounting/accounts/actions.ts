'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import {
  createGlAccount,
  updateGlAccount,
  retireGlAccount,
  loadGlChartTemplate,
  setGlAccountRoles,
  setGlAccountLinks,
  withdrawGlConfigChange,
} from '@/lib/api-gl';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { glFailure } from './_lib/failure';
import {
  parseCreateAccount,
  parseUpdateAccount,
  parseRetireAccount,
  parseRoles,
  parseLinks,
  parseRecordVersion,
} from './_lib/forms';
import type { GlFormState } from './_lib/state';

const PATH = '/accounting/accounts';
type Result = { pending: boolean } | { errors: Record<string, string> };
async function perform(
  form: FormData,
  write: (session: Session, key: string) => Promise<Result>,
  op: 'save' | 'withdraw' = 'save',
): Promise<GlFormState> {
  const session = await requireStaffSession(PATH);
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('gl.account.write'))
    return { key, error: 'Your roles do not include changing the chart of accounts.' };
  let result: Result;
  try {
    result = await write(session, key);
  } catch (err) {
    const failure = glFailure(err, op);
    return { key: nextKey(err, key), error: failure.message, reload: failure.reload };
  }
  if ('errors' in result) return { key, errors: result.errors };
  revalidatePath(PATH);
  return { key: randomUUID(), done: true, pending: result.pending };
}
export async function createGlAccountAction(_prev: GlFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parseCreateAccount(form);
    return parsed.ok
      ? { pending: (await createGlAccount(session, parsed.data, key)).status === 'pending' }
      : parsed;
  });
}
export async function updateGlAccountAction(_prev: GlFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parseUpdateAccount(form);
    return parsed.ok
      ? {
          pending:
            (await updateGlAccount(session, parsed.id, parsed.data, key)).status === 'pending',
        }
      : parsed;
  });
}
export async function retireGlAccountAction(_prev: GlFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parseRetireAccount(form);
    return parsed.ok
      ? {
          pending:
            (await retireGlAccount(session, parsed.id, parsed.data, key)).status === 'pending',
        }
      : parsed;
  });
}
export async function loadDefaultChartAction(_prev: GlFormState, form: FormData) {
  return perform(form, async (session, key) => ({
    pending: (await loadGlChartTemplate(session, key)).status === 'pending',
  }));
}
export async function setGlAccountRolesAction(_prev: GlFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parseRoles(form);
    return parsed.ok
      ? { pending: (await setGlAccountRoles(session, parsed.data, key)).status === 'pending' }
      : parsed;
  });
}
export async function setGlAccountLinksAction(_prev: GlFormState, form: FormData) {
  return perform(form, async (session, key) => {
    const parsed = parseLinks(form);
    return parsed.ok
      ? { pending: (await setGlAccountLinks(session, parsed.data, key)).status === 'pending' }
      : parsed;
  });
}
export async function withdrawGlConfigChangeAction(_prev: GlFormState, form: FormData) {
  return perform(
    form,
    async (session, key) => {
      const parsed = parseRecordVersion(form);
      if (!parsed.ok) return parsed;
      await withdrawGlConfigChange(session, parsed.data.id, parsed.data.expectedVersion, key);
      return { pending: false };
    },
    'withdraw',
  );
}
