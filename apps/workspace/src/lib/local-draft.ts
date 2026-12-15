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
export function localDraftKey(
  _field: LocalDraftField,
  _owner: string,
  _recordId: string,
): string {
  throw new Error('not implemented');
}

/** Keep the text; empty text removes the draft. A key outside LOCAL_DRAFT_FIELDS is refused (nothing stored). Never throws. */
export function saveDraft(_key: string, _text: string): void {
  throw new Error('not implemented');
}

/** The kept text, or null (none, refused key, older than seven days, unreadable, or no storage). Never throws. */
export function loadDraft(_key: string): string | null {
  throw new Error('not implemented');
}

/** Remove one draft. Never throws. */
export function clearDraft(_key: string): void {
  throw new Error('not implemented');
}

/** Remove every draft of this site (all keys that start with LOCAL_DRAFT_PREFIX). Never throws. */
export function clearAllDrafts(): void {
  throw new Error('not implemented');
}
