import 'server-only';

import {
  CommentDtoSchema,
  type CommentDto,
  type CreateCommentBody,
  type EditCommentBody,
  type RemoveCommentBody,
} from '@bos/contracts';

import { call, callList, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

const PATH = '/v1/comments';

/**
 * `GET /v1/comments?subjectType&subjectId&page`: one page of a record's thread, oldest first, with
 * the total from `X-Total-Count`. 404 when the parent record is out of reach, 403 for a portal user.
 */
export function listComments(
  session: Session,
  query: { subjectType: string; subjectId: string; page: number },
): Promise<{ items: CommentDto[]; total: number }> {
  return callList(
    session,
    `${PATH}?subjectType=${seg(query.subjectType)}&subjectId=${seg(query.subjectId)}&page=${query.page}`,
    CommentDtoSchema,
  );
}

/** `POST /v1/comments`: 201 with the new comment. Files are uploaded after it, to the returned id. */
export function createComment(
  session: Session,
  body: CreateCommentBody,
  idempotencyKey: string,
): Promise<CommentDto> {
  return call(session, PATH, CommentDtoSchema, jsonInit('POST', body, idempotencyKey));
}

/** `PATCH /v1/comments/:id`: the author edits the text and mentions; 409 when removed or stale. */
export function editComment(
  session: Session,
  id: string,
  body: EditCommentBody,
  idempotencyKey: string,
): Promise<CommentDto> {
  return call(
    session,
    `${PATH}/${seg(id)}`,
    CommentDtoSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

/** `POST /v1/comments/:id/remove`: the text is hidden; a reason is required for someone else's comment. */
export function removeComment(
  session: Session,
  id: string,
  body: RemoveCommentBody,
  idempotencyKey: string,
): Promise<CommentDto> {
  return call(
    session,
    `${PATH}/${seg(id)}/remove`,
    CommentDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
