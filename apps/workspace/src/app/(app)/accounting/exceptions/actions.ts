'use server';

import { randomUUID } from 'node:crypto';

import { IgnoreExceptionBodySchema, VersionBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { ignorePostingException, retryPostingException } from '@/lib/api-gl-books';

import type { ActionState } from '../books/action-state';
import { booksFailure } from '../books/failure';

const PATH = '/accounting/exceptions';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function value(form: FormData, name: string): string {
  const item = form.get(name);
  return typeof item === 'string' ? item : '';
}
function keyOf(form: FormData): string {
  const submitted = value(form, 'idempotencyKey');
  return /^[A-Za-z0-9-]{8,64}$/.test(submitted) ? submitted : randomUUID();
}

async function act(
  form: FormData,
  id: string,
  body: unknown,
  isIgnore: boolean,
): Promise<ActionState> {
  const key = keyOf(form);
  if (!UUID.test(id))
    return { key, error: 'This form is incomplete. Reload the page.', reload: true };
  const parsed = isIgnore
    ? IgnoreExceptionBodySchema.safeParse(body)
    : VersionBodySchema.safeParse(body);
  if (!parsed.success)
    return { key, error: 'This form is incomplete. Reload the page.', reload: true };
  const session = await requireStaffSession(PATH);
  if (!(await getPermissionCheck(session))('gl.exception.resolve'))
    return { key, error: 'Your roles do not include resolving posting exceptions.' };
  try {
    if (isIgnore)
      await ignorePostingException(
        session,
        id,
        parsed.data as { expectedVersion: number; reason: string },
        key,
      );
    else await retryPostingException(session, id, parsed.data, key);
  } catch (err) {
    const failure = booksFailure(err);
    return {
      key: failure.reload ? randomUUID() : key,
      error: failure.message,
      reload: failure.reload,
    };
  }
  revalidatePath(PATH);
  revalidatePath('/accounting/books');
  return { key: randomUUID(), done: 'Saved. Close this dialog to see the updated exceptions.' };
}

export async function retryExceptionAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return act(
    form,
    value(form, 'id'),
    { expectedVersion: Number(value(form, 'expectedVersion')) },
    false,
  );
}

export async function ignoreExceptionAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return act(
    form,
    value(form, 'id'),
    { expectedVersion: Number(value(form, 'expectedVersion')), reason: value(form, 'reason') },
    true,
  );
}
