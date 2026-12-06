// Pure rules of comments on business records (US-113, unit C01): the error makers, the mention list, the notice
// excerpt and the DTO mapper. No database here, so the rules test needs none.
import type { CommentAttachment, CommentDto } from '@bos/contracts';
import type { recordComments } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';

export type CommentRow = typeof recordComments.$inferSelect;

export const unknownSubject = () =>
  new BadRequestException({
    code: 'unknown_comment_subject',
    message: 'Comments are not available on this kind of record.',
  });
export const recordNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Record not found' });
export const commentNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Comment not found' });
export const mentionNotAllowed = (userIds: readonly string[]) =>
  new BadRequestException({
    code: 'mention_not_allowed',
    message: 'Some of the people you mentioned cannot see this record.',
    details: { userIds },
  });
export const commentRemoved = () =>
  new ConflictException({ code: 'comment_removed', message: 'This comment was removed.' });
export const staleVersion = () =>
  new ConflictException({
    code: 'conflict',
    message: 'This record was changed by someone else; reload it and try again',
  });
export const reasonRequired = () =>
  new BadRequestException({
    code: 'remove_reason_required',
    message: "Give a reason for removing someone else's comment.",
  });
export const forbidden = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });

/** The ids in first-seen order, each once. */
export function uniqueIds(ids: readonly string[]): string[] {
  void ids;
  throw new Error('not implemented');
}

/** A notice body: the first 140 characters, or 139 and an ellipsis when the comment is longer. */
export function noticeExcerpt(body: string): string {
  void body;
  throw new Error('not implemented');
}

/**
 * The DTO of one comment. `names` maps a user id to its display name; `mentions` a comment id to its mentioned user
 * ids; `attachments` a comment id to its clean files. A removed comment shows no body, mentions or files.
 */
export function toCommentDto(
  row: CommentRow,
  names: ReadonlyMap<string, string>,
  mentions: ReadonlyMap<string, readonly string[]>,
  attachments: ReadonlyMap<string, readonly CommentAttachment[]>,
  principal: Pick<Principal, 'userId' | 'grants'>,
): CommentDto {
  void [row, names, mentions, attachments, principal];
  throw new Error('not implemented');
}
