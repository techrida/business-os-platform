import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: ['sales'] }),
}));

const api = vi.hoisted(() => ({
  listComments: vi.fn(),
  createComment: vi.fn(),
  editComment: vi.fn(),
  removeComment: vi.fn(),
}));
vi.mock('@/lib/api-comments', () => api);
const kernel = vi.hoisted(() => ({ getMemoDirectory: vi.fn() }));
vi.mock('@/lib/api-kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-kernel')>()),
  getMemoDirectory: kernel.getMemoDirectory,
}));

const { addCommentAction, loadCommentsAction, removeCommentAction } = await import('./actions');

const SUBJECT = '11111111-1111-4111-8111-111111111111';
const CID = '22222222-2222-4222-8222-222222222222';
const M1 = '33333333-3333-4333-8333-333333333333';

const dto = (n: number) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  subjectType: 'lead',
  subjectId: SUBJECT,
  author: { id: M1, displayName: 'Dev Founder' },
  body: `c${n}`,
  mentions: [],
  attachments: [],
  createdAt: '2026-12-06T05:45:00.000Z',
  editedAt: null,
  removedAt: null,
  removedByName: null,
  canEdit: true,
  canRemove: true,
  version: 1,
});
const rows = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => dto(from + i));
const apiError = (status: number, code: string) =>
  new ApiError(status, 'x', { error: { code, message: 'The API wording.', correlationId: 'c' } });
const person = (userId: string, name: string, hidden?: boolean) => ({
  userId,
  name,
  jobTitle: 'Sales',
  department: 'Commercial',
  ...(hidden ? { hidden } : {}),
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('comment actions', () => {
  it('S1 load gathers every page and the people who may be mentioned', async () => {
    api.listComments
      .mockResolvedValueOnce({ items: rows(1, 50), total: 60 })
      .mockResolvedValueOnce({ items: rows(51, 10), total: 60 });
    kernel.getMemoDirectory.mockResolvedValue({
      currentUserId: 'me',
      people: [
        person('me', 'Caller'),
        person('h1', 'Hidden One', true),
        person('p1', 'Asha'),
        person('p2', 'Bikash'),
      ],
    });
    const r = await loadCommentsAction('lead', SUBJECT);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.comments).toHaveLength(60);
    expect(r.truncated).toBe(false);
    expect(r.people.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(api.listComments).toHaveBeenCalledTimes(2);
  });

  it('S2 load turns a refusal into words', async () => {
    kernel.getMemoDirectory.mockResolvedValue({ currentUserId: 'me', people: [] });
    api.listComments.mockRejectedValue(new ApiError(404, 'x'));
    expect(await loadCommentsAction('lead', SUBJECT)).toEqual({
      ok: false,
      status: 404,
      message: 'This record could not be found.',
    });
    api.listComments.mockClear();
    expect(await loadCommentsAction('Lead', SUBJECT)).toMatchObject({ ok: false, status: 400 });
    expect(api.listComments).not.toHaveBeenCalled();
  });

  it('S3 add refuses an empty comment without calling the API', async () => {
    const r = await addCommentAction({
      subjectType: 'lead',
      subjectId: SUBJECT,
      body: '   ',
      mentionUserIds: [],
      idempotencyKey: 'k1',
    });
    expect(r).toMatchObject({ ok: false, fieldError: 'body' });
    expect(api.createComment).not.toHaveBeenCalled();
  });

  it('S4 add sends the mentions and keeps the key after a timeout', async () => {
    const input = {
      subjectType: 'lead',
      subjectId: SUBJECT,
      body: 'hi @Asha',
      mentionUserIds: [M1],
      idempotencyKey: 'k1',
    };
    api.createComment.mockResolvedValueOnce(dto(1));
    expect(await addCommentAction(input)).toEqual({ ok: true, commentId: dto(1).id });
    expect(api.createComment).toHaveBeenCalledWith(
      expect.anything(),
      { subjectType: 'lead', subjectId: SUBJECT, body: 'hi @Asha', mentionUserIds: [M1] },
      'k1',
    );

    api.createComment.mockRejectedValueOnce(apiError(400, 'mention_not_allowed'));
    const refused = await addCommentAction(input);
    expect(refused).toMatchObject({
      ok: false,
      message:
        'Some of the people you mentioned cannot see this record. Remove their mention and try again.',
    });
    expect(refused.ok === false && refused.nextKey).not.toBe('k1');

    api.createComment.mockRejectedValueOnce(new Error('network'));
    const timeout = await addCommentAction(input);
    expect(timeout.ok === false && timeout.nextKey).toBe('k1');
  });

  it('S5 remove passes the reason and words a missing one', async () => {
    api.removeComment.mockResolvedValue(dto(1));
    await removeCommentAction({ id: CID, reason: '  ', expectedVersion: 1, idempotencyKey: 'k1' });
    expect(api.removeComment).toHaveBeenLastCalledWith(
      expect.anything(),
      CID,
      { expectedVersion: 1 },
      'k1',
    );
    await removeCommentAction({
      id: CID,
      reason: ' spam ',
      expectedVersion: 1,
      idempotencyKey: 'k1',
    });
    expect(api.removeComment).toHaveBeenLastCalledWith(
      expect.anything(),
      CID,
      { reason: 'spam', expectedVersion: 1 },
      'k1',
    );
    api.removeComment.mockRejectedValueOnce(apiError(400, 'remove_reason_required'));
    expect(
      await removeCommentAction({
        id: CID,
        reason: undefined,
        expectedVersion: 1,
        idempotencyKey: 'k1',
      }),
    ).toMatchObject({ ok: false, fieldError: 'reason' });
  });
});
