// Pure view model of the comments panel. Safe for Client Components (type-only import from the contracts).
import type { CommentDto } from '@bos/contracts';

import type { MemberOption } from '@/components/ui/member-picker';
import { formatBytes } from '@/lib/kernel-ui';

export interface CommentAttachmentView {
  documentId: string;
  filename: string;
  sizeLabel: string;
  href: string;
}
export interface CommentView {
  id: string;
  authorName: string;
  /** Null when removed. */
  body: string | null;
  mentions: readonly { id: string; displayName: string }[];
  attachments: readonly CommentAttachmentView[];
  createdLabel: string;
  edited: boolean;
  removedByName: string | null;
  removed: boolean;
  canEdit: boolean;
  canRemove: boolean;
  version: number;
}
export type CommentsLoad =
  | {
      ok: true;
      comments: CommentView[];
      total: number;
      /** True when more than `shownLimit` comments exist and only the first ones are shown. */
      truncated: boolean;
      people: MemberOption[];
      bodyMax: number;
      attachmentsMax: number;
    }
  | { ok: false; status: number; message: string };
export type CommentFormState =
  | { ok: true; commentId: string }
  | { ok: false; message: string; fieldError?: 'body' | 'reason' | undefined; nextKey: string };

/** Comments are fetched page by page up to this many (10 pages of COMMENT_PAGE_SIZE). */
export const COMMENTS_SHOWN_LIMIT = 500;

export function atTrigger(value: string, caret: number): boolean {
  void value;
  void caret;
  throw new Error('not implemented');
}
export function insertMention(
  value: string,
  caret: number,
  name: string,
): { value: string; caret: number } {
  void value;
  void caret;
  void name;
  throw new Error('not implemented');
}
export function mentionedIds(
  body: string,
  picked: readonly { id: string; name: string }[],
): string[] {
  void body;
  void picked;
  throw new Error('not implemented');
}
export function toCommentViews(
  rows: readonly CommentDto[],
  format: (iso: string) => string,
): CommentView[] {
  void rows;
  void format;
  throw new Error('not implemented');
}
