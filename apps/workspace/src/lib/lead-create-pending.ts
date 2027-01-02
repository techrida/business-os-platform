// Ephemeral, memory-only tracker for the last Create Lead submission so a client-side redirect to
// the new lead can emit committed/unknown results paired to the submit action. Never stores typed
// values or touches storage.

interface PendingLeadCreate {
  action: string;
  at: number;
}

const TTL_MS = 20_000;
const LEAD_DETAIL_PATH = /^\/leads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;
const LEAD_NEW_PATH = '/leads/new';

let pending: PendingLeadCreate | null = null;

export function markLeadCreatePending(action: string): void {
  pending = { action, at: Date.now() };
}

export function clearLeadCreatePending(): void {
  pending = null;
}

export interface CommittedLeadCreate {
  action: string;
  record: string | null;
}

/** Consumes the pending submit when a navigation reaches a lead detail route (create committed). */
export function consumeLeadCreateForPath(pathname: string): CommittedLeadCreate | null {
  if (pending === null) return null;
  if (Date.now() - pending.at > TTL_MS) {
    pending = null;
    return null;
  }
  const match = LEAD_DETAIL_PATH.exec(pathname);
  if (match !== null) {
    const action = pending.action;
    pending = null;
    return { action, record: match[1] ?? null };
  }
  if (pathname !== LEAD_NEW_PATH) pending = null;
  return null;
}

/** Consumes the pending submit when the tab hit a stale deployment error (outcome unknown). */
export function consumeLeadCreateUnknown(): string | null {
  if (pending === null) return null;
  if (Date.now() - pending.at > TTL_MS) {
    pending = null;
    return null;
  }
  const action = pending.action;
  pending = null;
  return action;
}
