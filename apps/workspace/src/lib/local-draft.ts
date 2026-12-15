// Unsent text of three plain-text fields is kept in this browser for the signed-in person
// (US-709, cheap form: no sync, no conflict handling); it clears on save, sign-out, and after seven days.
// Never add money or identity fields to LOCAL_DRAFT_FIELDS.

/** Prefix of every stored draft (ledger: names/platform/api.md, X-M03). */
export const LOCAL_DRAFT_PREFIX = 'bos.draft.';
/** A stored draft older than this is dropped when read. */
export const LOCAL_DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * The only fields whose unsent text may be kept on the device (US-709: approved, non-sensitive).
 * Never add a money, name, number, contact or identity field here.
 */
export const LOCAL_DRAFT_FIELDS = [
  'lead-note.subject',
  'lead-note.body',
  'timesheet.description',
] as const;
export type LocalDraftField = (typeof LOCAL_DRAFT_FIELDS)[number];

/** The key of one field's draft for one person and one record: `<field>/<owner>/<recordId>`. */
export function localDraftKey(field: LocalDraftField, owner: string, recordId: string): string {
  return `${field}/${owner}/${recordId}`;
}

/** Keep the text; empty text removes the draft. A key outside LOCAL_DRAFT_FIELDS is refused (nothing stored). Never throws. */
export function saveDraft(key: string, text: string): void {
  if (!allowed(key)) return;

  const store = storage();
  if (store === null) return;

  try {
    if (text === '') {
      store.removeItem(LOCAL_DRAFT_PREFIX + key);
    } else {
      store.setItem(
        LOCAL_DRAFT_PREFIX + key,
        JSON.stringify({ text, savedAt: Date.now() } satisfies StoredDraft),
      );
    }
  } catch {
    // Storage can be blocked or full; the form still works for this page view.
  }
}

/** The kept text, or null (none, refused key, older than seven days, unreadable, or no storage). Never throws. */
export function loadDraft(key: string): string | null {
  return readDraft(key, true);
}

/** Read a draft for a hydration-safe render without removing stale or malformed storage. */
export function readDraftSnapshot(key: string): string | null {
  return readDraft(key, false);
}

function readDraft(key: string, removeInvalid: boolean): string | null {
  if (!allowed(key)) return null;

  const store = storage();
  if (store === null) return null;

  try {
    const storageKey = LOCAL_DRAFT_PREFIX + key;
    const raw = store.getItem(storageKey);
    if (raw === null) return null;

    const value: unknown = JSON.parse(raw);
    if (
      typeof value !== 'object' ||
      value === null ||
      !('text' in value) ||
      typeof value.text !== 'string' ||
      !('savedAt' in value) ||
      typeof value.savedAt !== 'number'
    ) {
      if (removeInvalid) store.removeItem(storageKey);
      return null;
    }

    if (Date.now() - value.savedAt > LOCAL_DRAFT_MAX_AGE_MS) {
      if (removeInvalid) store.removeItem(storageKey);
      return null;
    }

    return value.text;
  } catch {
    return null;
  }
}

/** Remove one draft. Never throws. */
export function clearDraft(key: string): void {
  try {
    storage()?.removeItem(LOCAL_DRAFT_PREFIX + key);
  } catch {
    // Removing a draft must never interrupt the form.
  }
}

/** Remove every draft of this site (all keys that start with LOCAL_DRAFT_PREFIX). Never throws. */
export function clearAllDrafts(): void {
  const store = storage();
  if (store === null) return;

  try {
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key?.startsWith(LOCAL_DRAFT_PREFIX)) keys.push(key);
    }

    for (const key of keys) store.removeItem(key);
  } catch {
    // Storage can be blocked; sign-out still proceeds.
  }
}

type StoredDraft = { text: string; savedAt: number };

function allowed(key: string): boolean {
  const parts = key.split('/');
  const field = parts[0];
  return (LOCAL_DRAFT_FIELDS as readonly string[]).includes(field ?? '') && parts.length === 3;
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;

  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
