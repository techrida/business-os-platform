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

/**
 * Claims a random tab ID via sessionStorage + Web Locks API (`ifAvailable`).
 * Falls back cleanly to an ephemeral in-memory UUID when storage or locks are unavailable.
 */
export async function claimTabId(storageKey = 'bos_diag_tab_id'): Promise<string> {
  const fresh = randomUuidV4();
  if (typeof window === 'undefined') return fresh;
  try {
    const existing = window.sessionStorage?.getItem(storageKey);
    const candidate = existing && /^[0-9a-f-]{36}$/i.test(existing) ? existing : fresh;
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      let claimed = false;
      await navigator.locks.request(
        `bos-diag-tab:${candidate}`,
        { ifAvailable: true },
        async (lock) => {
          if (lock) claimed = true;
        },
      );
      if (!claimed) {
        window.sessionStorage?.setItem(storageKey, fresh);
        return fresh;
      }
    }
    window.sessionStorage?.setItem(storageKey, candidate);
    return candidate;
  } catch {
    return fresh;
  }
}
