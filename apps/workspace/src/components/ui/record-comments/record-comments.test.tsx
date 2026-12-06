// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, settle } from '@/test/form-interactions';

import type { CommentView, CommentsLoad } from './model';
import { RecordComments } from './record-comments';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  add: vi.fn(),
  edit: vi.fn(),
  remove: vi.fn(),
  sendFile: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/leads/x',
}));
vi.mock('./actions', () => ({
  loadCommentsAction: mocks.load,
  addCommentAction: mocks.add,
  editCommentAction: mocks.edit,
  removeCommentAction: mocks.remove,
}));
vi.mock('@/components/ui/send-file', () => ({
  sendFile: mocks.sendFile,
  SendInterrupted: class extends Error {},
}));
vi.mock('@/components/ui/toast', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SUBJECT = '11111111-1111-4111-8111-111111111111';
const M1 = '33333333-3333-4333-8333-333333333333';

const view = (over: Partial<CommentView> = {}): CommentView => ({
  id: 'c1',
  authorName: 'Dev Founder',
  body: 'First comment',
  mentions: [],
  attachments: [],
  createdLabel: '6 Dec 2026, 11:30',
  edited: false,
  removedByName: null,
  removed: false,
  canEdit: false,
  canRemove: false,
  version: 3,
  ...over,
});
const loaded = (
  comments: CommentView[],
  over: Partial<Extract<CommentsLoad, { ok: true }>> = {},
): CommentsLoad => ({
  ok: true,
  comments,
  total: comments.length,
  truncated: false,
  people: [{ id: M1, name: 'Dev Management', role: 'Manager' }],
  bodyMax: 10000,
  attachmentsMax: 5,
  ...over,
});

async function mount() {
  const m = await mountForm(<RecordComments subjectType="lead" subjectId={SUBJECT} />);
  await settle();
  return m;
}
const buttonNamed = (root: ParentNode, name: string) =>
  Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === name) ?? null;

/** Types into the comment textarea the way a browser edit does: value, caret, input event. */
async function typeInto(area: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text);
  area.setSelectionRange(text.length, text.length);
  await act(() => {
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
  await settle();
}
const textarea = (root: ParentNode) => root.querySelector('textarea') as HTMLTextAreaElement;

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

describe('the thread', () => {
  it('U1 shows a loading state, then the thread oldest first', async () => {
    let resolve!: (v: CommentsLoad) => void;
    mocks.load.mockReturnValue(new Promise<CommentsLoad>((r) => (resolve = r)));
    const m = await mountForm(<RecordComments subjectType="lead" subjectId={SUBJECT} />);
    expect(m.container.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(() => {
      resolve(loaded([view({ id: 'c1', body: 'First' }), view({ id: 'c2', body: 'Second' })]));
      return Promise.resolve();
    });
    await settle();
    const items = m.container.querySelectorAll('li');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('First');
    expect(items[1]?.textContent).toContain('Second');
    expect(m.container.querySelector('h2')?.textContent).toBe('Comments');
    expect(mocks.load).toHaveBeenCalledWith('lead', SUBJECT);
    await m.unmount();
  });

  it('U2 shows the empty state and the form', async () => {
    mocks.load.mockResolvedValue(loaded([]));
    const m = await mount();
    expect(m.container.textContent).toContain('No comments yet.');
    expect(textarea(m.container).placeholder).toBe('Write a comment. Type @ to mention someone.');
    expect(buttonNamed(m.container, 'Add comment')).not.toBeNull();
    await m.unmount();
  });

  it('U3 shows the API refusal and offers Try again', async () => {
    mocks.load.mockResolvedValue({
      ok: false,
      status: 403,
      message: 'Your roles do not let you read comments here.',
    });
    const m = await mount();
    expect(m.container.textContent).toContain('Comments could not be loaded');
    expect(m.container.textContent).toContain('Your roles do not let you read comments here.');
    expect(m.container.querySelector('textarea')).toBeNull();
    await click(buttonNamed(m.container, 'Try again'));
    await settle();
    expect(mocks.load).toHaveBeenCalledTimes(2);
    await m.unmount();
  });

  it('U4 never offers Edit or Remove the API did not allow', async () => {
    mocks.load.mockResolvedValue(loaded([view({ canEdit: false, canRemove: false })]));
    const m = await mount();
    expect(buttonNamed(m.container, 'Edit')).toBeNull();
    expect(buttonNamed(m.container, 'Remove')).toBeNull();
    await m.unmount();
  });

  it('U5 typing @ opens the MemberPicker and the pick is sent as a mention', async () => {
    mocks.load.mockResolvedValue(loaded([]));
    mocks.add.mockResolvedValue({ ok: true, commentId: 'c9' });
    const m = await mount();
    await typeInto(textarea(m.container), 'see @');
    const picker = document.querySelector('input[aria-label="Mention someone"]');
    expect(picker).not.toBeNull();
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes('Dev Management'),
    );
    await click(option ?? null);
    expect(textarea(m.container).value).toBe('see @Dev Management ');
    await click(buttonNamed(m.container, 'Add comment'));
    await settle();
    expect(mocks.add).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'see @Dev Management ', mentionUserIds: [M1] }),
    );
    expect(mocks.load).toHaveBeenCalledTimes(2);
    await m.unmount();
  });
});

describe('edit and remove', () => {
  it('U6 the author edits a comment and sees the edited mark', async () => {
    mocks.load.mockResolvedValue(loaded([view({ canEdit: true, canRemove: true })]));
    mocks.edit.mockResolvedValue({ ok: true, commentId: 'c1' });
    const m = await mount();
    await click(buttonNamed(m.container, 'Edit'));
    await typeInto(textarea(m.container), 'Changed text');
    await click(buttonNamed(m.container, 'Save'));
    await settle();
    expect(mocks.edit).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', body: 'Changed text', expectedVersion: 3 }),
    );
    await m.unmount();

    mocks.load.mockResolvedValue(loaded([view({ edited: true })]));
    const again = await mount();
    expect(again.container.textContent).toContain('edited');
    await again.unmount();
  });

  it('U7 a removed comment shows who removed it and no text', async () => {
    mocks.load.mockResolvedValue(
      loaded([view({ removed: true, body: null, removedByName: 'Dev Founder', canEdit: false })]),
    );
    const m = await mount();
    expect(m.container.textContent).toContain('Removed by Dev Founder');
    expect(m.container.textContent).not.toContain('First comment');
    expect(m.container.querySelectorAll('li button')).toHaveLength(0);
    await m.unmount();
  });

  it("U8 a moderator must give a reason to remove someone else's comment", async () => {
    mocks.load.mockResolvedValue(loaded([view({ canEdit: false, canRemove: true })]));
    mocks.remove.mockResolvedValue({ ok: true, commentId: 'c1' });
    const m = await mount();
    await click(buttonNamed(m.container, 'Remove'));
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain('Remove comment');
    const reason = dialog.querySelector('textarea[name="reason"]') as HTMLTextAreaElement;
    expect(reason).not.toBeNull();
    await click(buttonNamed(dialog, 'Remove comment'));
    expect(dialog.textContent).toContain("Give a reason for removing someone else's comment.");
    expect(mocks.remove).not.toHaveBeenCalled();
    await typeInto(reason, 'spam');
    await click(buttonNamed(dialog, 'Remove comment'));
    await settle();
    expect(mocks.remove).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', reason: 'spam', expectedVersion: 3 }),
    );
    await m.unmount();

    document.body.innerHTML = '';
    mocks.load.mockResolvedValue(loaded([view({ canEdit: true, canRemove: true })]));
    const own = await mount();
    await click(buttonNamed(own.container, 'Remove'));
    expect(document.querySelector('[role="dialog"] textarea[name="reason"]')).toBeNull();
    await own.unmount();
  });
});

describe('files', () => {
  const pick = async (root: ParentNode, count: number) => {
    const input = root.querySelector('input[type="file"]') as HTMLInputElement;
    const files = Array.from(
      { length: count },
      (_, i) => new File(['abcd'], `f${i + 1}.pdf`, { type: 'application/pdf' }),
    );
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    await act(() => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return Promise.resolve();
    });
    await settle();
  };

  it('U9 files picked before Add comment upload to the new comment', async () => {
    mocks.load.mockResolvedValue(loaded([]));
    mocks.add.mockResolvedValue({ ok: true, commentId: 'c1' });
    mocks.sendFile.mockReturnValue({
      done: Promise.resolve({ status: 201, body: null }),
      abort: vi.fn(),
    });
    const m = await mount();
    await typeInto(textarea(m.container), 'with files');
    await pick(m.container, 2);
    await click(buttonNamed(m.container, 'Add comment'));
    await settle();
    expect(mocks.sendFile).toHaveBeenCalledTimes(2);
    expect(mocks.sendFile).toHaveBeenCalledWith(
      '/api/comments/c1/files',
      expect.any(File),
      expect.objectContaining({ 'x-file-name': 'f1.pdf' }),
      expect.any(Function),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      'Comment added. Files appear once they pass the virus scan.',
    );
    await m.unmount();
  });

  it('U10 at most five files, and a failed upload is named', async () => {
    mocks.load.mockResolvedValue(loaded([]));
    mocks.add.mockResolvedValue({ ok: true, commentId: 'c1' });
    let n = 0;
    mocks.sendFile.mockImplementation(() => {
      n += 1;
      return { done: Promise.resolve({ status: n === 2 ? 409 : 201, body: null }), abort: vi.fn() };
    });
    const m = await mount();
    await typeInto(textarea(m.container), 'six files');
    await pick(m.container, 6);
    expect(m.container.querySelectorAll('[aria-label^="Remove f"]')).toHaveLength(5);
    expect(buttonNamed(m.container, 'Attach file')?.disabled).toBe(true);
    await click(buttonNamed(m.container, 'Add comment'));
    await settle();
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining('f2.pdf'));
    await m.unmount();
  });
});
