import type { CommentDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { formatBytes } from '@/lib/kernel-ui';

import { atTrigger, insertMention, mentionedIds, toCommentViews } from './model';

const ID = '11111111-1111-4111-8111-111111111111';
const DOC = '33333333-3333-4333-8333-333333333333';

const row = (over: Partial<CommentDto> = {}): CommentDto => ({
  id: ID,
  subjectType: 'lead',
  subjectId: ID,
  author: { id: ID, displayName: 'Dev Management' },
  body: 'Hello',
  mentions: [],
  attachments: [],
  createdAt: '2026-12-06T05:45:00.000Z',
  editedAt: null,
  removedAt: null,
  removedByName: null,
  canEdit: true,
  canRemove: true,
  version: 1,
  ...over,
});

describe('mention helpers', () => {
  it('M1 atTrigger opens the picker only for an @ that starts a word', () => {
    expect(atTrigger('@', 1)).toBe(true);
    expect(atTrigger('hi @', 4)).toBe(true);
    expect(atTrigger('a@b', 2)).toBe(false);
    expect(atTrigger('hi', 2)).toBe(false);
    expect(atTrigger('x\n@', 3)).toBe(true);
  });

  it('M2 insertMention replaces the @ with the name and a space', () => {
    expect(insertMention('hi @', 4, 'Dev Management')).toEqual({
      value: 'hi @Dev Management ',
      caret: 19,
    });
  });

  it('M3 mentionedIds keeps only names still in the text, once each', () => {
    const picked = [
      { id: 'A', name: 'Asha' },
      { id: 'B', name: 'Bikash' },
      { id: 'A', name: 'Asha' },
    ];
    expect(mentionedIds('@Asha please check', picked)).toEqual(['A']);
    expect(mentionedIds('@Asha and @Bikash', picked)).toEqual(['A', 'B']);
  });
});

describe('toCommentViews', () => {
  it('M4 marks edited and removed comments and links files', () => {
    const edited = row({
      editedAt: '2026-12-06T06:00:00.000Z',
      attachments: [{ documentId: DOC, filename: 'a.pdf', sizeBytes: 2048 }],
    });
    const removed = row({
      id: DOC,
      body: null,
      removedAt: '2026-12-06T07:00:00.000Z',
      removedByName: 'Dev Founder',
    });
    const [first, second] = toCommentViews([edited, removed], (iso) => `at ${iso}`);
    expect(first?.edited).toBe(true);
    expect(first?.authorName).toBe('Dev Management');
    expect(first?.attachments[0]?.href).toBe(`/api/comments/files/${DOC}`);
    expect(first?.attachments[0]?.sizeLabel).toBe(formatBytes(2048));
    expect(first?.createdLabel).toBe('at 2026-12-06T05:45:00.000Z');
    expect(second?.removed).toBe(true);
    expect(second?.body).toBeNull();
    expect(second?.removedByName).toBe('Dev Founder');
  });
});
