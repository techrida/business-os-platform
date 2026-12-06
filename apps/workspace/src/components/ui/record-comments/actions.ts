'use server';

import type { CommentFormState, CommentsLoad } from './model';

export async function loadCommentsAction(
  subjectType: string,
  subjectId: string,
): Promise<CommentsLoad> {
  void subjectType;
  void subjectId;
  return await Promise.reject(new Error('not implemented'));
}

export async function addCommentAction(input: {
  subjectType: string;
  subjectId: string;
  body: string;
  mentionUserIds: string[];
  idempotencyKey: string;
}): Promise<CommentFormState> {
  void input;
  return await Promise.reject(new Error('not implemented'));
}

export async function editCommentAction(input: {
  id: string;
  body: string;
  mentionUserIds: string[];
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<CommentFormState> {
  void input;
  return await Promise.reject(new Error('not implemented'));
}

export async function removeCommentAction(input: {
  id: string;
  reason: string | undefined;
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<CommentFormState> {
  void input;
  return await Promise.reject(new Error('not implemented'));
}
