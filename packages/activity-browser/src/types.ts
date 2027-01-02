import type {
  ActivityKind,
  ActivityLossCode,
  ActivityMode,
  ActivitySource,
  ActivitySurface,
} from '@bos/contracts/constants';

export interface ActivityPolicyState {
  mode: ActivityMode;
  policy: number;
  leaseUntilMs: number;
  expiresAtMs: number;
  sessionAlias: string;
  build: string;
  surface: ActivitySurface;
}

export interface ActivityEventDraft {
  route: string;
  kind: ActivityKind;
  stage: string;
  action?: string;
  parent?: string;
  control?: string;
  source?: ActivitySource;
  request?: string;
  form?: string;
  durationMs?: number;
  detail?: Record<string, string | number | boolean | null>;
}

export interface ActivityEventRecord extends ActivityEventDraft {
  seq: number;
  wallMs: number;
  monoMs: number;
  detail: Record<string, string | number | boolean | null>;
}

export interface ActivityLossRange {
  reason: ActivityLossCode;
  first: number;
  last: number;
  count: number;
}

export interface ActivityBatchPayload {
  v: 1;
  policy: number;
  build: string;
  sessionAlias: string;
  tab: string;
  doc: string;
  batch: string;
  sentMs: number;
  lost: ActivityLossRange[];
  events: ActivityEventRecord[];
}

export function randomUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const heldTabClaims = new Map<string, { tabId: string; release: () => void; promise: Promise<void> }>();

/**
 * Claims a random tab ID via sessionStorage + Web Locks API (`ifAvailable`). The lock is held for
 * the document lifetime: releasing it early would let another tab take over a still-live tab ID.
 * Returns an ephemeral in-memory UUID when storage or locks are unavailable.
 */
export async function claimTabId(storageKey = 'bos_diag_tab_id'): Promise<string> {
  if (typeof window === 'undefined') return randomUuidV4();
  const existingClaim = heldTabClaims.get(storageKey);
  if (existingClaim) return existingClaim.tabId;

  const fresh = randomUuidV4();
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  let candidate = fresh;
  try {
    const stored = window.sessionStorage?.getItem(storageKey);
    candidate =
      stored && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(stored)
        ? stored
        : fresh;
  } catch {
    candidate = fresh;
  }

  if (!locks?.request) {
    try {
      window.sessionStorage?.setItem(storageKey, candidate);
    } catch {
      // Storage blocked: the in-memory candidate remains usable for this document.
    }
    return candidate;
  }

  async function claim(id: string): Promise<{ claimed: boolean; release: (() => void) | null; promise: Promise<void> | null }> {
    let resolveAcquired: (value: boolean) => void = () => undefined;
    const acquired = new Promise<boolean>((resolve) => {
      resolveAcquired = resolve;
    });
    let releaseFn: (() => void) | null = null;
    let holdPromise: Promise<void> | null = null;
    try {
      const request = locks!.request(`bos-diag-tab:${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolveAcquired(false);
          return;
        }
        resolveAcquired(true);
        holdPromise = new Promise<void>((resolve) => {
          releaseFn = resolve;
        });
        return holdPromise;
      });
      // Keep the lock request alive for the document; a rejection counts as "not claimed".
      void request.catch(() => {
        resolveAcquired(false);
      });
      const claimed = await acquired;
      if (!claimed) return { claimed: false, release: null, promise: null };
      return { claimed: true, release: releaseFn, promise: holdPromise };
    } catch {
      resolveAcquired(false);
      return { claimed: await acquired, release: releaseFn, promise: holdPromise };
    }
  }

  let claimResult = await claim(candidate);
  if (!claimResult.claimed) {
    candidate = fresh;
    claimResult = await claim(candidate);
  }
  if (!claimResult.claimed) return fresh;

  try {
    window.sessionStorage?.setItem(storageKey, candidate);
  } catch {
    // Storage blocked; the lock still guards this tab ID until unload.
  }
  const release = claimResult.release;
  const entry = {
    tabId: candidate,
    release: () => {
      heldTabClaims.delete(storageKey);
      release?.();
    },
    promise: claimResult.promise ?? Promise.resolve(),
  };
  heldTabClaims.set(storageKey, entry);
  window.addEventListener(
    'pagehide',
    () => {
      entry.release();
    },
    { once: true },
  );
  return candidate;
}

/** Releases a held tab lock (page unload or tests only). */
export function releaseTabId(storageKey = 'bos_diag_tab_id'): void {
  const entry = heldTabClaims.get(storageKey);
  if (!entry) return;
  entry.release();
}

/** True while this document still holds the tab ID lock. */
export function holdsTabId(storageKey = 'bos_diag_tab_id'): boolean {
  return heldTabClaims.has(storageKey);
}
