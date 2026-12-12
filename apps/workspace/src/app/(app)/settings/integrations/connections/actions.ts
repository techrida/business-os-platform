'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { ApiError } from '@/lib/api';
import {
  createConnection,
  retryCall,
  testConnection,
  updateConnection,
} from '@/lib/api-integrations';

import { fail, ok, type ActionState } from '../../action-state';
import { describeError } from '../../admin-errors';
import { keyOf } from '../../company-accounts/idempotency';
import { requireSection } from '../../guard';
import { CONNECTION_NAME_MAX, JSON_TEXT_MAX } from './copy';

// The Connections screen's Server Actions. Each re-checks the section (an action is its own request); the API
// still decides. Credentials leave in the create body only: never in `fields`, a message, a log line or a URL.

const PATH = '/settings/integrations/connections';
const Id = z.guid();
const NameSchema = z.string().trim().min(1).max(CONNECTION_NAME_MAX);
const AdapterKey = z.string().regex(/^[a-z][a-z0-9_]*$/);
const Version = z.number().int().min(1);
const NOT_FOUND = 'That connection could not be found. Reload the page.';

/** A text field as typed; a file in its place counts as empty. */
const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** Parses text as a JSON object. Undefined for anything else (array, null, number, bad JSON, too long). */
function jsonObject(text: string): Record<string, unknown> | undefined {
  if (text.length > JSON_TEXT_MAX) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The first key of the API's `error.fieldErrors` that is one of the form's fields, else undefined. */
function apiField(error: unknown): 'adapterKey' | 'name' | 'config' | 'credentials' | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const parsed = z
    .object({ error: z.object({ fieldErrors: z.record(z.string(), z.string()) }) })
    .safeParse(error.body);
  if (!parsed.success) return undefined;
  return (['adapterKey', 'name', 'config', 'credentials'] as const).find(
    (key) => key in parsed.data.error.fieldErrors,
  );
}

function statusOf(error: unknown): number | null {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    return typeof error.status === 'number' ? error.status : null;
  }
  return null;
}

export async function addConnectionAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('connections');
  const adapterKey = text(formData, 'adapterKey');
  const name = text(formData, 'name');
  const configText = text(formData, 'config');
  const credentialsText = text(formData, 'credentials');
  const fields = { adapterKey, name, config: configText };

  const config = jsonObject(configText === '' ? '{}' : configText);
  const credentials = credentialsText === '' ? undefined : jsonObject(credentialsText);

  const fieldErrors: Record<string, string> = {};
  if (!AdapterKey.safeParse(adapterKey).success) {
    fieldErrors.adapterKey = 'Choose a service.';
  }
  if (name === '') {
    fieldErrors.name = 'Enter a name.';
  } else if (name.length > CONNECTION_NAME_MAX) {
    fieldErrors.name = 'Keep the name to 120 characters or fewer.';
  }
  if (config === undefined) {
    fieldErrors.config = 'Enter the settings as a JSON object, for example {}.';
  }
  if (credentialsText !== '' && credentials === undefined) {
    fieldErrors.credentials = 'Enter the credentials as a JSON object. Type them again.';
  }
  if (Object.keys(fieldErrors).length > 0) {
    return { status: 'error', message: 'Check the highlighted fields.', fields, fieldErrors };
  }

  let row;
  try {
    row = await createConnection(
      session,
      {
        adapterKey,
        name: NameSchema.parse(name),
        config: config as Record<string, unknown>,
        ...(credentials === undefined ? {} : { credentials }),
      },
      keyOf(formData.get('idempotencyKey')),
    );
  } catch (error) {
    const message = describeError(error, 'add connections');
    if (statusOf(error) === 422) {
      return {
        status: 'error',
        message,
        fields,
        fieldErrors: { [apiField(error) ?? 'config']: message },
      };
    }
    if (statusOf(error) === 409) {
      return { status: 'error', message, fields, fieldErrors: { name: message } };
    }
    return fail(message, fields);
  }
  revalidatePath(PATH);
  return ok(`Added ${row.name}. Press Test connection to switch it on.`);
}

export async function testConnectionAction(id: string): Promise<ActionState> {
  const session = await requireSection('connections');
  if (!Id.safeParse(id).success) return fail(NOT_FOUND);
  let result;
  try {
    result = await testConnection(session, id);
  } catch (error) {
    revalidatePath(PATH);
    return fail(describeError(error, 'test connections'));
  }
  revalidatePath(PATH);
  revalidatePath(`${PATH}/${id}`);
  return result.ok
    ? ok('The connection works. It is active.')
    : fail(`The test failed: ${result.error ?? 'no answer'}`);
}

export async function disableConnectionAction(
  id: string,
  version: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('connections');
  if (!Id.safeParse(id).success || !Version.safeParse(version).success) return fail(NOT_FOUND);
  let row;
  try {
    row = await updateConnection(
      session,
      id,
      { version, status: 'disabled' },
      keyOf(idempotencyKey),
    );
  } catch (error) {
    revalidatePath(PATH);
    return fail(describeError(error, 'disable connections'));
  }
  revalidatePath(PATH);
  return ok(`Disabled ${row.name}.`);
}

export async function retryCallAction(
  connectionId: string,
  callId: string,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('connections');
  if (!Id.safeParse(connectionId).success || !Id.safeParse(callId).success) {
    return fail('That call could not be found. Reload the page.');
  }
  try {
    await retryCall(session, callId, keyOf(idempotencyKey));
  } catch (error) {
    revalidatePath(`${PATH}/${connectionId}`);
    return fail(describeError(error, 'retry calls'));
  }
  revalidatePath(`${PATH}/${connectionId}`);
  return ok('Queued again. It runs within a few seconds.');
}
