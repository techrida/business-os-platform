'use server';

import {
  COMMENT_ATTACHMENTS_MAX,
  COMMENT_BODY_MAX,
  COMMENT_PAGE_SIZE,
  ErrorBodySchema,
} from '@bos/contracts';

import { nextKey } from '@/components/p2/crm/idempotency';
import type { MemberOption } from '@/components/ui/member-picker';
import { ApiError } from '@/lib/api';
import { createComment, editComment, listComments, removeComment } from '@/lib/api-comments';
import { failureOf, getMemoDirectory } from '@/lib/api-kernel';
import { requireStaffSession } from '@/lib/bff';
import { when } from '@/lib/kernel-format';

import { COMMENTS_SHOWN_LIMIT, toCommentViews } from './model';
import type { CommentFormState, CommentsLoad } from './model';

const SUBJECT_TYPE = /^[a-z][a-z0-9_]{1,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REASON_NEEDED = "Give a reason for removing someone else's comment.";

function codeOf(err: unknown): string | undefined {
  if (!(err instanceof ApiError)) return undefined;
  const parsed = ErrorBodySchema.safeParse(err.body);
  return parsed.success ? parsed.data.error.code : undefined;
}

function commentFailure(err: unknown): string {
  if (err instanceof ApiError) {
    const code = codeOf(err);
    if (err.status === 400 && code === 'mention_not_allowed') {
      return 'Some of the people you mentioned cannot see this record. Remove their mention and try again.';
    }
    if (err.status === 400 && code === 'remove_reason_required') return REASON_NEEDED;
    if (err.status === 409 && code === 'comment_removed') {
      return 'This comment was removed. Reload the page to see the thread.';
    }
    if (err.status === 409 && code === 'conflict') {
      return 'This comment was changed by someone else. Reload the page and try again.';
    }
    if (err.status === 404) return 'This comment or its record could not be found.';
    if (err.status === 403) return 'Your roles do not allow this.';
  }
  return failureOf(err).message;
}

async function loadPeople(session: Awaited<ReturnType<typeof requireStaffSession>>) {
  try {
    const directory = await getMemoDirectory(session);
    return directory.people
      .filter((p) => p.hidden !== true && p.userId !== directory.currentUserId)
      .map((p): MemberOption => ({
        id: p.userId,
        name: p.name,
        role: [p.jobTitle, p.department].filter(Boolean).join(' · '),
        group: p.department,
      }));
  } catch {
    return [];
  }
}

export async function loadCommentsAction(
  subjectType: string,
  subjectId: string,
): Promise<CommentsLoad> {
  const session = await requireStaffSession('/');
  if (!SUBJECT_TYPE.test(subjectType) || !UUID.test(subjectId)) {
    return { ok: false, status: 400, message: 'Comments could not be loaded.' };
  }
  const fetchAll = async () => {
    const collected: Awaited<ReturnType<typeof listComments>>['items'] = [];
    let total = 0;
    for (let page = 1; ; page += 1) {
      const result = await listComments(session, { subjectType, subjectId, page });
      collected.push(...result.items);
      total = result.total;
      if (
        collected.length >= total ||
        result.items.length < COMMENT_PAGE_SIZE ||
        collected.length >= COMMENTS_SHOWN_LIMIT
      ) {
        break;
      }
    }
    return { rows: collected, total };
  };
  try {
    const [{ rows, total }, people] = await Promise.all([fetchAll(), loadPeople(session)]);
    return {
      ok: true,
      comments: toCommentViews(rows, (iso) => when(iso, 'datetime')),
      total,
      truncated: total > rows.length,
      people,
      bodyMax: COMMENT_BODY_MAX,
      attachmentsMax: COMMENT_ATTACHMENTS_MAX,
    };
  } catch (err) {
    const f = failureOf(err);
    return {
      ok: false,
      status: f.status,
      message:
        f.status === 404
          ? 'This record could not be found.'
          : f.status === 403
            ? 'Your roles do not let you read comments here.'
            : 'Comments could not be loaded.',
    };
  }
}

function checkBody(raw: string, key: string): { body: string } | CommentFormState {
  const body = raw.trim();
  if (body === '') {
    return { ok: false, message: 'Write a comment first.', fieldError: 'body', nextKey: key };
  }
  if (body.length > COMMENT_BODY_MAX) {
    return {
      ok: false,
      message: 'A comment can be at most 10,000 characters.',
      fieldError: 'body',
      nextKey: key,
    };
  }
  return { body };
}

export async function addCommentAction(input: {
  subjectType: string;
  subjectId: string;
  body: string;
  mentionUserIds: string[];
  idempotencyKey: string;
}): Promise<CommentFormState> {
  const session = await requireStaffSession('/');
  const key = input.idempotencyKey;
  const checked = checkBody(input.body, key);
  if (!('body' in checked)) return checked;
  try {
    const created = await createComment(
      session,
      {
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        body: checked.body,
        mentionUserIds: input.mentionUserIds,
      },
      key,
    );
    return { ok: true, commentId: created.id };
  } catch (err) {
    return { ok: false, message: commentFailure(err), nextKey: nextKey(err, key) };
  }
}

export async function editCommentAction(input: {
  id: string;
  body: string;
  mentionUserIds: string[];
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<CommentFormState> {
  const session = await requireStaffSession('/');
  const key = input.idempotencyKey;
  const checked = checkBody(input.body, key);
  if (!('body' in checked)) return checked;
  try {
    await editComment(
      session,
      input.id,
      {
        body: checked.body,
        mentionUserIds: input.mentionUserIds,
        expectedVersion: input.expectedVersion,
      },
      key,
    );
    return { ok: true, commentId: input.id };
  } catch (err) {
    return { ok: false, message: commentFailure(err), nextKey: nextKey(err, key) };
  }
}

export async function removeCommentAction(input: {
  id: string;
  reason: string | undefined;
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<CommentFormState> {
  const session = await requireStaffSession('/');
  const key = input.idempotencyKey;
  const reason = input.reason?.trim() || undefined;
  try {
    await removeComment(
      session,
      input.id,
      { ...(reason !== undefined ? { reason } : {}), expectedVersion: input.expectedVersion },
      key,
    );
    return { ok: true, commentId: input.id };
  } catch (err) {
    if (err instanceof ApiError && err.status === 400 && codeOf(err) === 'remove_reason_required') {
      return {
        ok: false,
        message: REASON_NEEDED,
        fieldError: 'reason',
        nextKey: nextKey(err, key),
      };
    }
    return { ok: false, message: commentFailure(err), nextKey: nextKey(err, key) };
  }
}
