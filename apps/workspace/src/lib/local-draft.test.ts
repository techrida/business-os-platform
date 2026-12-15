// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LOCAL_DRAFT_PREFIX,
  clearAllDrafts,
  clearDraft,
  loadDraft,
  localDraftKey,
  saveDraft,
} from './local-draft';

const OWNER = 'user-1';
const LEAD = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  window.localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('keys', () => {
  it('a key is field, person and record; the text is stored under the prefix', () => {
    const key = localDraftKey('lead-note.subject', OWNER, LEAD);
    expect(key).toBe('lead-note.subject/user-1/11111111-1111-4111-8111-111111111111');

    saveDraft(key, 'Call back Friday');

    const raw = window.localStorage.getItem(LOCAL_DRAFT_PREFIX + key);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw ?? 'null')).toEqual({
      text: 'Call back Friday',
      savedAt: expect.any(Number),
    });
    expect(loadDraft(key)).toBe('Call back Friday');
  });

  it("two people on one browser never read each other's draft", () => {
    const ownerKey = localDraftKey('timesheet.description', OWNER, 'new');
    saveDraft(ownerKey, 'Mine');

    expect(loadDraft(localDraftKey('timesheet.description', 'user-2', 'new'))).toBeNull();
  });
});

describe('refused fields', () => {
  it.each([
    'expense.amount/user-1/r',
    'employee.pan/user-1/r',
    'lead.phone/user-1/r',
    'lead-note.subject/user-1',
    'lead-note.subject',
  ])('money and identity fields are refused: %s', (key) => {
    saveDraft(key, '5000');
    expect(window.localStorage.length).toBe(0);

    window.localStorage.setItem(
      LOCAL_DRAFT_PREFIX + key,
      JSON.stringify({ text: 'x', savedAt: Date.now() }),
    );
    expect(loadDraft(key)).toBeNull();
  });
});

describe('save, load and clear', () => {
  it('saving empty text removes the draft', () => {
    const key = localDraftKey('lead-note.subject', OWNER, LEAD);
    saveDraft(key, 'a');

    saveDraft(key, '');

    expect(window.localStorage.getItem(LOCAL_DRAFT_PREFIX + key)).toBeNull();
  });

  it('clearDraft removes only that draft', () => {
    const subjectKey = localDraftKey('lead-note.subject', OWNER, LEAD);
    const bodyKey = localDraftKey('lead-note.body', OWNER, LEAD);
    saveDraft(subjectKey, 'Call back');
    saveDraft(bodyKey, 'Asked for the price list');

    clearDraft(subjectKey);

    expect(loadDraft(subjectKey)).toBeNull();
    expect(loadDraft(bodyKey)).toBe('Asked for the price list');
  });

  it('clearAllDrafts removes every draft and nothing else', () => {
    const subjectKey = localDraftKey('lead-note.subject', OWNER, LEAD);
    const bodyKey = localDraftKey('lead-note.body', OWNER, LEAD);
    saveDraft(subjectKey, 'Call back');
    saveDraft(bodyKey, 'Asked for the price list');
    window.localStorage.setItem('bos.dev-menu', '1');

    clearAllDrafts();

    const keys = Array.from({ length: window.localStorage.length }, (_, index) =>
      window.localStorage.key(index),
    );
    expect(keys.filter((key) => key?.startsWith(LOCAL_DRAFT_PREFIX))).toEqual([]);
    expect(window.localStorage.getItem('bos.dev-menu')).toBe('1');
  });
});
