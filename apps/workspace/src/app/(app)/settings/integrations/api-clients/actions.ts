'use server';

import { PUBLIC_API_PERMISSIONS } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { createApiClient, revokeApiClient } from '@/lib/api-api-clients';

import { fail, ok, type ActionState } from '../../action-state';
import { describeError } from '../../admin-errors';
import { keyOf } from '../../company-accounts/idempotency';
import { requireSection } from '../../guard';
import { API_CLIENT_NAME_MAX, EXPIRY_CHOICES } from './copy';
import type { CreateApiClientState } from './state';

// The API clients screen's Server Actions. Each re-checks the section (an action is its own request); the API still
// decides. The token goes back in the state only, never in `fields`, a log line or a URL.

const PATH = '/settings/integrations/api-clients';
const Id = z.guid();
const NameSchema = z.string().trim().min(1).max(API_CLIENT_NAME_MAX);

/** A text field as typed; a file in its place counts as empty. */
const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
};

export async function createApiClientAction(
  _previous: CreateApiClientState,
  formData: FormData,
): Promise<CreateApiClientState> {
  const session = await requireSection('api-clients');
  const name = text(formData, 'name');
  const expiresIn = text(formData, 'expiresIn');
  const allowed = new Set<string>(PUBLIC_API_PERMISSIONS.map((p) => p.key));
  const permissionKeys = [
    ...new Set(formData.getAll('permissionKeys').filter((k) => typeof k === 'string')),
  ].filter((k) => allowed.has(k));
  const fields = { name, expiresIn };

  const fieldErrors: Record<string, string> = {};
  const parsedName = NameSchema.safeParse(name);
  if (!parsedName.success) {
    fieldErrors.name =
      name.trim() === '' ? 'Enter a name.' : 'Keep the name to 120 characters or fewer.';
  }
  if (permissionKeys.length === 0) {
    fieldErrors.permissionKeys = 'Tick at least one thing this client may do.';
  }
  if (!EXPIRY_CHOICES.some((choice) => choice.value === expiresIn)) {
    fieldErrors.expiresIn = 'Choose when the token expires.';
  }
  if (!parsedName.success || Object.keys(fieldErrors).length > 0) {
    return { status: 'error', message: 'Check the highlighted fields.', fields, fieldErrors };
  }

  const expiresAt =
    expiresIn === 'never'
      ? null
      : new Date(Date.now() + Number(expiresIn) * 86_400_000).toISOString();
  let created;
  try {
    created = await createApiClient(
      session,
      { name: parsedName.data, permissionKeys, expiresAt },
      keyOf(formData.get('idempotencyKey')),
    );
  } catch (error) {
    return { ...fail(describeError(error, 'create API clients'), fields) };
  }
  revalidatePath(PATH);
  return {
    status: 'ok',
    message: `Created ${created.client.name}.`,
    token: created.token,
    clientName: created.client.name,
    clientId: created.clientId,
    tokenUrl: created.tokenUrl,
    scope: created.scope,
  };
}

export async function revokeApiClientAction(
  id: string,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('api-clients');
  if (!Id.safeParse(id).success)
    return fail('That API client could not be found. Reload the page.');
  try {
    const row = await revokeApiClient(session, id, keyOf(idempotencyKey));
    revalidatePath(PATH);
    return ok(`Revoked ${row.name}. Its token no longer works.`);
  } catch (error) {
    // A 409 (already revoked or expired) means the page was out of date: refresh it so the row shows its real state.
    revalidatePath(PATH);
    return fail(describeError(error, 'revoke API clients'));
  }
}
