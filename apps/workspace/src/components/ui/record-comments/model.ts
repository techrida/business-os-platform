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
  if (caret < 1 || value[caret - 1] !== '@') return false;
  if (caret === 1) return true;
  const before = value[caret - 2];
  return before === ' ' || before === '\t' || before === '\n';
}

export function insertMention(
  value: string,
  caret: number,
  name: string,
): { value: string; caret: number } {
  return {
    value: `${value.slice(0, caret - 1)}@${name} ${value.slice(caret)}`,
    caret: caret - 1 + name.length + 2,
  };
}

export function mentionedIds(
  body: string,
  picked: readonly { id: string; name: string }[],
): string[] {
  const ids: string[] = [];
  for (const person of picked) {
    if (body.includes(`@${person.name}`) && !ids.includes(person.id)) ids.push(person.id);
  }
  return ids;
}

export function toCommentViews(
  rows: readonly CommentDto[],
  format: (iso: string) => string,
): CommentView[] {
  return rows.map((row) => ({
    id: row.id,
    authorName: row.author.displayName,
    body: row.body,
    mentions: row.mentions,
    attachments: row.attachments.map((a) => ({
      documentId: a.documentId,
      filename: a.filename,
      sizeLabel: formatBytes(a.sizeBytes),
      href: `/api/comments/files/${encodeURIComponent(a.documentId)}`,
    })),
    createdLabel: format(row.createdAt),
    edited: row.editedAt !== null,
    removedByName: row.removedByName,
    removed: row.removedAt !== null,
    canEdit: row.canEdit,
    canRemove: row.canRemove,
    version: row.version,
  }));
}
