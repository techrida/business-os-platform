'use server';

import { randomUUID } from 'node:crypto';

import {
  OpenBooksBodySchema,
  RecordSignoffBodySchema,
  UpdateGlBooksBodySchema,
  VersionBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { createDocument, uploadDocumentContent } from '@/lib/api-kernel';
import { isStepUpRequired, redirectToStepUp, requireStaffSession } from '@/lib/bff';
import { listGlAccounts } from '@/lib/api-gl';
import {
  getGlBooks,
  openBooks,
  recordSignoff,
  startRebuild,
  startTrial,
  updateGlBooks,
} from '@/lib/api-gl-books';
import { getPermissionCheck } from '@/lib/live-permissions';
import { peekSession } from '@/lib/session';
import { ApiError } from '@/lib/api';

import { booksFailure } from './failure';
import type { ActionState } from './action-state';

const BOOKS = '/accounting/books';
const EXCEPTIONS = '/accounting/exceptions';

function value(form: FormData, key: string): string {
  const result = form.get(key);
  return typeof result === 'string' ? result : '';
}

function keyOf(form: FormData): string {
  const key = value(form, 'idempotencyKey');
  return /^[A-Za-z0-9-]{8,64}$/.test(key) ? key : randomUUID();
}

function invalid(key: string): ActionState {
  return { key, error: 'This form is incomplete. Reload the page and try again.', reload: true };
}

async function perform(
  form: FormData,
  path: string,
  permission: string,
  write: (session: Awaited<ReturnType<typeof requireStaffSession>>, key: string) => Promise<void>,
): Promise<ActionState> {
  const key = keyOf(form);
  const session = await requireStaffSession(path);
  if (!(await getPermissionCheck(session))(permission))
    return { key, error: 'Your roles do not include the books.' };
  try {
    await write(session, key);
  } catch (err) {
    if (isStepUpRequired(err)) redirectToStepUp(BOOKS);
    const failure = booksFailure(err);
    return {
      key: failure.reload ? randomUUID() : key,
      error: failure.message,
      reload: failure.reload,
    };
  }
  revalidatePath(BOOKS);
  revalidatePath(EXCEPTIONS);
  return { key: randomUUID(), done: 'Saved. Close this dialog to see the updated books.' };
}

export async function startTrialAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return perform(form, BOOKS, 'gl.books.manage', async (session, key) => {
    const parsed = VersionBodySchema.safeParse({
      expectedVersion: Number(value(form, 'expectedVersion')),
    });
    if (!parsed.success) throw new ApiError(400, 'The form is incomplete');
    await startTrial(session, parsed.data, key);
  });
}

export async function startRebuildAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return perform(form, BOOKS, 'gl.books.manage', async (session, key) => {
    const parsed = VersionBodySchema.safeParse({
      expectedVersion: Number(value(form, 'expectedVersion')),
    });
    if (!parsed.success) throw new ApiError(400, 'The form is incomplete');
    await startRebuild(session, parsed.data, key);
  });
}

export async function updateBooksAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return perform(form, BOOKS, 'gl.books.manage', async (session, key) => {
    const rawDate = value(form, 'booksStartDate');
    const rawTolerance = value(form, 'roundingToleranceNpr');
    const parsed = UpdateGlBooksBodySchema.safeParse({
      expectedVersion: Number(value(form, 'expectedVersion')),
      booksStartDate: rawDate === '' ? null : rawDate,
      ...(rawTolerance !== '' ? { roundingToleranceNpr: rawTolerance } : {}),
    });
    if (!parsed.success) throw new ApiError(400, 'The form is incomplete');
    await updateGlBooks(session, parsed.data, key);
  });
}

async function readIdToken(sessionId: string): Promise<string | undefined> {
  return (await peekSession(sessionId))?.idToken;
}

export async function openBooksAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const key = keyOf(form);
  const confirmText = value(form, 'confirmText');
  const body = OpenBooksBodySchema.safeParse({
    expectedVersion: Number(value(form, 'expectedVersion')),
    confirmText,
  });
  if (!body.success) return invalid(key);
  return perform(form, BOOKS, 'gl.books.open', async (session, idempotencyKey) => {
    await openBooks(session, body.data, idempotencyKey, await readIdToken(session.id));
  });
}

export async function recordSignoffAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return perform(form, BOOKS, 'gl.books.manage', async (session, key) => {
    const file = form.get('letter');
    if (!(file instanceof File) || file.size === 0)
      throw new ApiError(422, 'Attach the signed letter.');
    const area = value(form, 'area');
    const books = await getGlBooks(session);
    let table: string;
    let ids: string[];
    if (area === 'chart') {
      const accounts = await listGlAccounts(session);
      ids = accounts.filter((account) => account.isExample).map((account) => account.id);
      if (ids.length === 0) throw new ApiError(422, 'There are no example chart rows to cover.');
      table = 'gl_accounts';
    } else if (area === 'posting_rules' && books.activeRuleSetId) {
      table = 'posting_rule_sets';
      ids = [books.activeRuleSetId];
    } else {
      throw new ApiError(400, 'Pick the chart or the posting rules.');
    }
    const created = await createDocument(session, {
      ownerType: 'adviser_signoff',
      ownerId: session.orgId,
      filename: file.name,
      declaredMime: file.type,
      sizeBytes: file.size,
    });
    await uploadDocumentContent(session, created, {
      body: file.stream(),
      contentLength: file.size,
      contentType: file.type,
    });
    const body = RecordSignoffBodySchema.safeParse({
      area,
      adviserName: value(form, 'adviserName'),
      firm: value(form, 'firm') || undefined,
      signedOn: value(form, 'signedOn'),
      documentId: created.documentId,
      covers: [{ table, ids }],
      note: value(form, 'note') || undefined,
    });
    if (!body.success) throw new ApiError(400, 'Check the sign-off details.');
    await recordSignoff(session, body.data, key);
  });
}
