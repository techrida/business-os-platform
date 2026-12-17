'use server';

import { randomUUID } from 'node:crypto';

import { IgnoreExceptionBodySchema, VersionBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { keyOf } from '@/components/p2/crm/idempotency';
import { isGuid } from '@/components/p2/customers/format';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { ignorePostingException, retryPostingException } from '@/lib/api-gl-books';

import { formText as value } from '../_lib/request-helpers';
import type { ActionState } from '../books/action-state';
import { booksFailure } from '../books/failure';

const PATH = '/accounting/exceptions';

async function act(
  form: FormData,
  id: string,
  body: unknown,
  isIgnore: boolean,
): Promise<ActionState> {
  const key = keyOf(form);
  if (!isGuid(id)) return { key, error: 'This form is incomplete. Reload the page.', reload: true };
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
