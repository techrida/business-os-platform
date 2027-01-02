/**
 * In-memory recovery of safe entries typed in Create Lead. Nothing here touches storage or cookies:
 * the snapshot lives only in this tab's JavaScript memory, is scoped to one account and one route,
 * and is only shown for the person to copy or type again. It is never restored into a form.
 */

export interface RecoveryEntry {
  key: string;
  label: string;
  value: string;
}

export interface RecoverySnapshot {
  account: string;
  path: string;
  entries: RecoveryEntry[];
  /** Set when the tab saw a stale-deployment error, so a remounted page offers the entries again. */
  stale: boolean;
}

export const LEAD_CREATE_PATH = '/leads/new';

const LEAD_RECOVERY_FIELDS: readonly { name: string; label: string }[] = [
  { name: 'title', label: 'Lead title' },
  { name: 'source', label: 'Lead source' },
  { name: 'campaign', label: 'Campaign' },
  { name: 'companyName', label: 'Company or organization' },
  { name: 'contactName', label: 'Contact person' },
  { name: 'email', label: 'Email' },
  { name: 'address.line', label: 'Address' },
  { name: 'address.city', label: 'City' },
  { name: 'address.country', label: 'Country' },
  { name: 'requirement', label: 'Requirement' },
  { name: 'expectedValue', label: 'Expected value' },
  { name: 'currency', label: 'Currency' },
  { name: 'probability', label: 'Probability' },
  { name: 'expectedClose', label: 'Expected close' },
  { name: 'notes', label: 'Notes' },
  { name: 'followUpKind', label: 'Follow-up type' },
  { name: 'followUpAt', label: 'Follow-up time' },
  { name: 'followUpSubject', label: 'Follow-up subject' },
];

const PHONE_ROW = /^phones\.(\d+)\.number$/;
const MAX_PHONE_ROWS = 20;
const WORD_FIELDS = new Set(['source', 'followUpKind']);

function displayValue(name: string, value: string): string {
  const trimmed = value.trim();
  if (!WORD_FIELDS.has(name)) return trimmed;
  const words = trimmed.replaceAll('_', ' ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** The safe Create Lead entries a form currently holds, in the form's field order. */
export function leadRecoveryEntries(form: FormData): RecoveryEntry[] {
  const entries: RecoveryEntry[] = [];
  for (const { name, label } of LEAD_RECOVERY_FIELDS) {
    const value = form.get(name);
    if (typeof value !== 'string' || value.trim() === '') continue;
    entries.push({ key: name, label, value: displayValue(name, value) });
  }
  const phones = new Map<number, string>();
  for (const key of new Set(form.keys())) {
    const match = PHONE_ROW.exec(key);
    if (match === null) continue;
    const row = Number(match[1]);
    if (!Number.isSafeInteger(row) || row < 0 || row >= MAX_PHONE_ROWS) continue;
    const value = form.get(key);
    if (typeof value !== 'string' || value.trim() === '') continue;
    phones.set(row, value.trim());
  }
  for (const row of [...phones.keys()].sort((a, b) => a - b)) {
    entries.push({
      key: `phones.${row}.number`,
      label: `Phone ${row + 1}`,
      value: phones.get(row)!,
    });
  }
  return entries;
}

let activeAccount: string | null = null;
let snapshot: RecoverySnapshot | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function sameEntries(a: readonly RecoveryEntry[], b: readonly RecoveryEntry[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, index) =>
        entry.key === b[index]?.key &&
        entry.label === b[index]?.label &&
        entry.value === b[index]?.value,
    )
  );
}

export function subscribeRecovery(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isLeadCreatePath(path: string): boolean {
  return path === LEAD_CREATE_PATH;
}

/**
 * Bind the in-memory snapshot to the signed-in account. A different account never sees the previous
 * account's entries: changing it clears the snapshot.
 */
export function setRecoveryAccount(account: string | null): void {
  if (activeAccount === account) return;
  activeAccount = account;
  snapshot = null;
  emit();
}

export function captureLeadForm(account: string | null, path: string, form: FormData): void {
  if (account === null || account !== activeAccount || !isLeadCreatePath(path)) return;
  // Once a stale-deployment prompt has handed the entries to the person to copy, new typing in a
  // remounted form must not overwrite them.
  if (snapshot?.stale === true) return;
  const entries = leadRecoveryEntries(form);
  if (entries.length === 0) {
    if (snapshot === null) return;
    snapshot = null;
    emit();
    return;
  }
  if (
    snapshot !== null &&
    snapshot.account === account &&
    snapshot.path === path &&
    sameEntries(snapshot.entries, entries)
  ) {
    return;
  }
  snapshot = { account, path, entries, stale: false };
  emit();
}

export function markStaleRecovery(): void {
  if (snapshot === null || snapshot.account !== activeAccount || snapshot.stale) return;
  snapshot = { ...snapshot, stale: true };
  emit();
}

export function dismissRecovery(): void {
  if (snapshot === null) return;
  snapshot = null;
  emit();
}

/** Leaving the Create Lead screen discards entries that were kept for it. */
export function dismissRecoveryElsewhere(path: string): void {
  if (snapshot === null || snapshot.path === path) return;
  snapshot = null;
  emit();
}

export function readRecovery(account: string | null, path: string): RecoverySnapshot | null {
  if (account === null || snapshot === null) return null;
  if (snapshot.account !== account || snapshot.path !== path) return null;
  return snapshot;
}

/** For the error boundary, which renders above the shell and still belongs to the last account. */
export function readRecoveryForLastAccount(path: string): RecoverySnapshot | null {
  if (activeAccount === null || snapshot === null) return null;
  if (snapshot.account !== activeAccount || snapshot.path !== path) return null;
  return snapshot;
}
