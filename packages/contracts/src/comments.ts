// Contracts for comments on business records (US-113, unit C01). Staff only. Who may read or add a comment follows
// the parent record. Attachments are uploaded after the comment exists, through POST /v1/documents with
// ownerType 'record_comment' and ownerId = the comment id.
import { z } from 'zod';

const isoDateTime = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);
const expectedVersion = z.number().int().min(1);

export const COMMENT_BODY_MAX = 10000;
export const COMMENT_MENTIONS_MAX = 20;
export const COMMENT_ATTACHMENTS_MAX = 5;
/** Comments per page of GET /v1/comments, oldest first. */
export const COMMENT_PAGE_SIZE = 50;
/** The documents owner type of a comment's files. */
export const COMMENT_DOCUMENT_OWNER_TYPE = 'record_comment';

export const CommentSubjectTypeSchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

export const ListCommentsQuerySchema = z.object({
  subjectType: CommentSubjectTypeSchema,
  subjectId: z.guid(),
  page: z.coerce.number().int().min(1).default(1),
});
export type ListCommentsQuery = z.infer<typeof ListCommentsQuerySchema>;

export const CreateCommentBodySchema = z.strictObject({
  subjectType: CommentSubjectTypeSchema,
  subjectId: z.guid(),
  body: text(COMMENT_BODY_MAX),
  mentionUserIds: z.array(z.guid()).max(COMMENT_MENTIONS_MAX).default([]),
});
export type CreateCommentBody = z.infer<typeof CreateCommentBodySchema>;

export const EditCommentBodySchema = z.strictObject({
  body: text(COMMENT_BODY_MAX),
  mentionUserIds: z.array(z.guid()).max(COMMENT_MENTIONS_MAX).default([]),
  expectedVersion,
});
export type EditCommentBody = z.infer<typeof EditCommentBodySchema>;

export const RemoveCommentBodySchema = z.strictObject({
  reason: text(1000).optional(),
  expectedVersion,
});
export type RemoveCommentBody = z.infer<typeof RemoveCommentBodySchema>;

export const CommentPersonSchema = z.object({ id: z.guid(), displayName: z.string() });
export type CommentPerson = z.infer<typeof CommentPersonSchema>;

export const CommentAttachmentSchema = z.object({
  documentId: z.guid(),
  filename: z.string(),
  sizeBytes: z.number(),
});
export type CommentAttachment = z.infer<typeof CommentAttachmentSchema>;

export const CommentDtoSchema = z.object({
  id: z.guid(),
  subjectType: z.string(),
  subjectId: z.guid(),
  author: CommentPersonSchema,
  /** Null when removed. */
  body: z.string().nullable(),
  mentions: z.array(CommentPersonSchema),
  attachments: z.array(CommentAttachmentSchema),
  createdAt: isoDateTime,
  editedAt: isoDateTime.nullable(),
  removedAt: isoDateTime.nullable(),
  removedByName: z.string().nullable(),
  canEdit: z.boolean(),
  canRemove: z.boolean(),
  version: z.number(),
});
export type CommentDto = z.infer<typeof CommentDtoSchema>;
