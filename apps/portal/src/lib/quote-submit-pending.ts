// Ephemeral, memory-only tracker for the last vendor quotation submit so the post-redirect page can
// emit success paired to the submit action. No values, no storage.

interface PendingQuoteSubmit {
  action: string;
  at: number;
}

const TTL_MS = 20_000;
const QUOTE_PATH = /^\/vendor\/rfqs\/[0-9a-f-]{36}\/quote\/?$/i;

let pending: PendingQuoteSubmit | null = null;

export function markQuoteSubmitPending(action: string): void {
  pending = { action, at: Date.now() };
}

export function clearQuoteSubmitPending(): void {
  pending = null;
}

/** Consumes the pending submit when the quote page comes back with `sent=1`. */
export function consumeQuoteSubmitForPath(pathname: string, searchToken: string): string | null {
  if (pending === null) return null;
  if (Date.now() - pending.at > TTL_MS) {
    pending = null;
    return null;
  }
  if (!pathname.startsWith('/vendor/rfqs/')) {
    pending = null;
    return null;
  }
  const quotePage = QUOTE_PATH.test(pathname);
  if (quotePage && /(?:^|&)sent=1(?:&|$)/.test(searchToken)) {
    const action = pending.action;
    pending = null;
    return action;
  }
  if (!quotePage) pending = null;
  return null;
}
