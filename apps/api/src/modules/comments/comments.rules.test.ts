// The pure comment rules (unit C01): the mention list, the notice excerpt and the DTO mapper.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/comments/comments.rules.test.ts
import { randomUUID } from 'node:crypto';

import type { AccessScope, CommentAttachment, Permission } from '@bos/contracts';
import { CommentDtoSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { type CommentRow, noticeExcerpt, toCommentDto, uniqueIds } from './comments.rules';

const A = randomUUID();
const B = randomUUID();
const C = randomUUID();
const M = randomUUID();

function row(overrides: Partial<CommentRow> = {}): CommentRow {
  const at = new Date('2026-12-01T10:00:00.000Z');
  return {
    id: randomUUID(),
    tenantId: randomUUID(),
    organizationId: randomUUID(),
    subjectType: 'lead',
    subjectId: randomUUID(),
    authorUserId: A,
    body: 'Called the customer',
    editedAt: null,
    removedAt: null,
    removedBy: null,
    removeReason: null,
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

const viewer = (userId: string, grants: [Permission, AccessScope][] = []) => ({
  userId,
  grants: new Map(grants),
});

const names = new Map([
  [A, 'Asha'],
  [B, 'Bikash'],
  [M, 'Maya'],
]);

describe('comment rules', () => {
  it('uniqueIds keeps the first of each id', () => {
    expect(uniqueIds(['a', 'b', 'a'])).toEqual(['a', 'b']);
  });

  it('noticeExcerpt cuts long bodies', () => {
    expect(noticeExcerpt('x'.repeat(200))).toBe(`${'x'.repeat(139)}…`);
    expect(noticeExcerpt('short')).toBe('short');
  });

  it("toCommentDto hides a removed comment's body, mentions and files", () => {
    const removed = row({
      removedAt: new Date('2026-12-02T10:00:00.000Z'),
      removedBy: A,
      version: 2,
    });
    const file: CommentAttachment = { documentId: randomUUID(), filename: 'a.pdf', sizeBytes: 10 };
    const dto = toCommentDto(
      removed,
      names,
      new Map([[removed.id, [B]]]),
      new Map([[removed.id, [file]]]),
      viewer(A, [['comments.moderate', 'all']]),
    );
    expect(dto).toMatchObject({
      body: null,
      mentions: [],
      attachments: [],
      canEdit: false,
      canRemove: false,
      removedByName: 'Asha',
      removedAt: '2026-12-02T10:00:00.000Z',
    });
    expect(CommentDtoSchema.parse(dto)).toEqual(dto);
  });

  it('toCommentDto lets the author edit and a moderator remove', () => {
    const live = row();
    const mentions = new Map([[live.id, [B]]]);
    const of = (v: ReturnType<typeof viewer>) => toCommentDto(live, names, mentions, new Map(), v);
    const byAuthor = of(viewer(A));
    expect(byAuthor).toMatchObject({
      body: 'Called the customer',
      author: { id: A, displayName: 'Asha' },
      mentions: [{ id: B, displayName: 'Bikash' }],
      canEdit: true,
      canRemove: true,
    });
    expect(CommentDtoSchema.parse(byAuthor)).toEqual(byAuthor);
    expect(of(viewer(M, [['comments.moderate', 'all']]))).toMatchObject({
      canEdit: false,
      canRemove: true,
    });
    expect(of(viewer(C))).toMatchObject({ canEdit: false, canRemove: false });
  });
});
