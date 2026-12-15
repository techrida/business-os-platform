// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LOCAL_DRAFT_PREFIX,
  clearAllDrafts,
  clearDraft,
  loadDraft,
  localDraftKey,
  readDraftSnapshot,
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
    const savedAt: unknown = expect.any(Number);
    const value: unknown = JSON.parse(raw ?? 'null');
    expect(value).toEqual({
      text: 'Call back Friday',
      savedAt,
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

describe('age and broken storage', () => {
  it('a draft older than seven days reads as none and is removed', () => {
    const key = localDraftKey('lead-note.subject', OWNER, LEAD);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    saveDraft(key, 'old');

    vi.setSystemTime(new Date('2026-12-07T23:59:59Z'));
    expect(loadDraft(key)).toBe('old');

    vi.setSystemTime(new Date('2026-12-08T00:00:01Z'));
    expect(loadDraft(key)).toBeNull();
    expect(window.localStorage.getItem(LOCAL_DRAFT_PREFIX + key)).toBeNull();
  });

  it('a render snapshot reads an expired draft without mutating storage', () => {
    const key = localDraftKey('lead-note.subject', OWNER, LEAD);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    saveDraft(key, 'old');

    vi.setSystemTime(new Date('2026-12-08T00:00:01Z'));
    expect(readDraftSnapshot(key)).toBeNull();
    expect(window.localStorage.getItem(LOCAL_DRAFT_PREFIX + key)).not.toBeNull();

    expect(loadDraft(key)).toBeNull();
    expect(window.localStorage.getItem(LOCAL_DRAFT_PREFIX + key)).toBeNull();
  });

  it('broken or blocked storage never throws', () => {
    const key = localDraftKey('lead-note.subject', OWNER, LEAD);
    window.localStorage.setItem(LOCAL_DRAFT_PREFIX + key, '{not json');
    expect(loadDraft(key)).toBeNull();

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(() => saveDraft(key, 'x')).not.toThrow();

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(loadDraft(key)).toBeNull();
  });
});
