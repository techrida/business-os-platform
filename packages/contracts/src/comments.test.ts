// The comment contracts (unit C01, US-113): the create body trims, caps and refuses extra keys; a removed comment's
// DTO carries a null body.
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { CommentDtoSchema, CreateCommentBodySchema } from './comments.js';

const base = { subjectType: 'lead', subjectId: randomUUID() };

describe('comment contracts', () => {
  it('create body trims, caps and defaults', () => {
    expect(CreateCommentBodySchema.parse({ ...base, body: '  hi  ' })).toEqual({
      ...base,
      body: 'hi',
      mentionUserIds: [],
    });
    expect(CreateCommentBodySchema.safeParse({ ...base, body: '' }).success).toBe(false);
    const mentionUserIds = Array.from({ length: 21 }, () => randomUUID());
    expect(CreateCommentBodySchema.safeParse({ ...base, body: 'hi', mentionUserIds }).success).toBe(
      false,
    );
    expect(
      CreateCommentBodySchema.safeParse({ ...base, body: 'hi', attachmentIds: [randomUUID()] })
        .success,
    ).toBe(false);
  });

  it('a removed comment DTO has a null body', () => {
    const now = new Date().toISOString();
    const dto = {
      id: randomUUID(),
      subjectType: 'lead',
      subjectId: randomUUID(),
      author: { id: randomUUID(), displayName: 'Asha' },
      body: null,
      mentions: [],
      attachments: [],
      createdAt: now,
      editedAt: null,
      removedAt: now,
      removedByName: 'Asha',
      canEdit: false,
      canRemove: false,
      version: 2,
    };
    expect(CommentDtoSchema.parse(dto)).toEqual(dto);
  });
});
