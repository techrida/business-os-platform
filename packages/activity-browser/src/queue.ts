import {
  ACTIVITY_DEFAULT_FLUSH_EVENTS,
  ACTIVITY_DEFAULT_FLUSH_MS,
  ACTIVITY_FALLBACK_TIMER_MS,
  ACTIVITY_IDLE_TIMEOUT_MS,
  ACTIVITY_MAX_BATCH_BYTES,
  ACTIVITY_MAX_DELAY_MS,
  ACTIVITY_MAX_EVENTS_PER_BATCH,
  ACTIVITY_MAX_LOSS_RANGES,
  ACTIVITY_QUEUE_MAX_BYTES,
  ACTIVITY_QUEUE_MAX_EVENTS,
  ACTIVITY_RETRY_BACKOFF_MS,
  type ActivityLossCode,
} from '@bos/contracts/constants';

import { parseReceipt, sanitizeEventDraft, sanitizePolicy } from './safety.js';
import {
  randomUuidV4,
  type ActivityBatchPayload,
  type ActivityEventDraft,
  type ActivityEventRecord,
  type ActivityLossRange,
  type ActivityPolicyState,
} from './types.js';

export interface ActivityQueueOptions {
  endpoint?: string;
  leaseEndpoint?: string;
  tabId: string;
  docId: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  onStop?: (reason: string) => void;
  onPolicyUpdate?: (policy: ActivityPolicyState) => void;
}

const HIGH_PRIORITY_KINDS = new Set(['error', 'result', 'validation']);

/** Reasons that may not be resumed in this document; a new authorized shell is required. */
const PERMANENT_STOP_REASONS = new Set([
  'lease_expired',
  'unauthorized',
  'schema_rejected',
  'policy_off',
  'policy_invalid',
]);

function utf8Bytes(str: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).byteLength;
  return str.length;
}

/**
 * Pure bounded in-memory activity queue and lifecycle dispatcher.
 * - Scrubs and allowlists every event before it enters memory.
 * - Caps memory at 128 events / 64 KiB; drops oldest low-priority event on overflow with a gap record.
 * - Schedules normal flushes after paint via `requestIdleCallback` (1,500 ms) or 250 ms fallback.
 * - Enforces full HTTP status state machine (200/400/401/403/409/413/422/429/502/503/504).
 * - Stops permanently after lease expiry until a new authorized shell.
 */
export class ActivityQueue {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly onStop: ((reason: string) => void) | undefined;
  private readonly onPolicyUpdate: ((policy: ActivityPolicyState) => void) | undefined;
  private readonly docId: string;
  private tabId: string;

  private policy: ActivityPolicyState | null = null;
  private terminated: string | null = null;
  private seq = 0;
  private lastAckSeq = 0;
  private events: ActivityEventRecord[] = [];
  private approxBytes = 0;
  private lost: ActivityLossRange[] = [];
  private inFlight = false;
  private retryAttempt = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private idleHandle: number | null = null;
  private totalDropped = 0;
  private rejectedCount = 0;
  private scrubbedCount = 0;
  private rateLimitedCount = 0;
  private offlineCount = 0;
  private unacknowledgedCount = 0;

  constructor(opts: ActivityQueueOptions) {
    this.endpoint = opts.endpoint ?? '/telemetry/activity';
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = opts.now ?? (() => Date.now());
    this.onStop = opts.onStop;
    this.onPolicyUpdate = opts.onPolicyUpdate;
    this.docId = opts.docId;
    this.tabId = opts.tabId;
  }

  get stats() {
    return {
      queued: this.events.length,
      approxBytes: this.approxBytes,
      lastSeq: this.seq,
      lastAckSeq: this.lastAckSeq,
      dropped: this.totalDropped,
      rejected: this.rejectedCount,
      scrubbed: this.scrubbedCount,
      rateLimited: this.rateLimitedCount,
      offline: this.offlineCount,
      unacknowledged: this.unacknowledgedCount,
      inFlight: this.inFlight,
      active: this.policy !== null && this.policy.mode !== 'off' && this.terminated === null,
      terminated: this.terminated,
    };
  }

  setTabId(tabId: string): void {
    this.tabId = tabId;
  }

  /** Starts (or reboots) capture from a sanitized, unexpired policy. */
  start(policyInput: ActivityPolicyState, nowMs = this.now()): boolean {
    if (this.terminated !== null && PERMANENT_STOP_REASONS.has(this.terminated)) return false;
    const policy = sanitizePolicy(policyInput);
    if (policy === null) {
      this.terminate('policy_invalid');
      return false;
    }
    if (nowMs >= policy.leaseUntilMs || nowMs >= policy.expiresAtMs) {
      this.terminate('lease_expired');
      return false;
    }
    this.policy = { ...policy };
    this.terminated = null;
    this.retryAttempt = 0;
    return true;
  }

  /** Applies a lease extension (from a valid receipt or explicit lease refresh). */
  extendLease(leaseUntilMs: number, policyVersion?: number, nowMs = this.now()): boolean {
    if (!this.policy) return false;
    if (
      typeof leaseUntilMs !== 'number' ||
      !Number.isFinite(leaseUntilMs) ||
      leaseUntilMs <= 0 ||
      leaseUntilMs < nowMs ||
      nowMs >= this.policy.expiresAtMs
    ) {
      this.terminate('lease_expired');
      return false;
    }
    const capped = Math.min(leaseUntilMs, this.policy.expiresAtMs, nowMs + 60_000);
    this.policy = {
      ...this.policy,
      leaseUntilMs: capped,
      ...(typeof policyVersion === 'number' && Number.isInteger(policyVersion) && policyVersion >= 0
        ? { policy: policyVersion }
        : {}),
    };
    this.onPolicyUpdate?.(this.policy);
    return true;
  }

  stop(reason: string, permanent = true): void {
    this.clearTimers();
    this.policy = null;
    this.events = [];
    this.approxBytes = 0;
    this.lost = [];
    this.terminated = permanent ? reason : null;
    this.onStop?.(reason);
  }

  /** Private hard stop used for lease expiry, auth, schema and context errors. */
  private terminate(reason: string): void {
    this.clearTimers();
    const hadState = this.policy !== null || this.terminated !== reason;
    this.policy = null;
    this.events = [];
    this.approxBytes = 0;
    this.lost = [];
    this.terminated = reason;
    if (hadState) this.onStop?.(reason);
  }

  private recordLoss(reason: ActivityLossCode, seqNum: number): void {
    this.totalDropped += 1;
    const existing = this.lost.find((r) => r.reason === reason && r.last + 1 === seqNum);
    if (existing) {
      existing.last = seqNum;
      existing.count += 1;
      return;
    }
    if (this.lost.length < ACTIVITY_MAX_LOSS_RANGES) {
      this.lost.push({ reason, first: seqNum, last: seqNum, count: 1 });
    } else {
      const last = this.lost[this.lost.length - 1]!;
      last.last = Math.max(last.last, seqNum);
      last.count += 1;
    }
  }

  enqueue(draft: ActivityEventDraft): string | null {
    if (this.terminated !== null) return null;
    if (!this.policy || this.policy.mode === 'off') return null;
    const now = this.now();
    if (now >= this.policy.leaseUntilMs || now >= this.policy.expiresAtMs) {
      this.terminate('lease_expired');
      return null;
    }

    // Secret scrub and allowlist BEFORE the event enters memory or takes a sequence number.
    const safe = sanitizeEventDraft(draft);
    this.scrubbedCount += safe.scrubbed;
    if (safe.draft === null) {
      this.rejectedCount += 1;
      return null;
    }
    const clean = safe.draft;

    this.seq += 1;
    const record: ActivityEventRecord = {
      ...clean,
      seq: this.seq,
      wallMs: now,
      monoMs: typeof performance !== 'undefined' ? Math.max(0, performance.now()) : 0,
      detail: clean.detail ?? {},
    };
    const estBytes = utf8Bytes(JSON.stringify(record));

    // Overflow: evict oldest low-priority event first.
    while (
      this.events.length >= ACTIVITY_QUEUE_MAX_EVENTS ||
      this.approxBytes + estBytes > ACTIVITY_QUEUE_MAX_BYTES
    ) {
      const idx = this.events.findIndex((e) => !HIGH_PRIORITY_KINDS.has(e.kind));
      const dropIdx = idx === -1 ? 0 : idx;
      const [dropped] = this.events.splice(dropIdx, 1);
      if (!dropped) break;
      this.approxBytes = Math.max(0, this.approxBytes - utf8Bytes(JSON.stringify(dropped)));
      this.recordLoss('queue_overflow', dropped.seq);
    }

    this.events.push(record);
    this.approxBytes += estBytes;

    if (HIGH_PRIORITY_KINDS.has(record.kind) || this.events.length >= ACTIVITY_DEFAULT_FLUSH_EVENTS) {
      this.scheduleFlush(0);
    } else if (!this.flushTimer && this.idleHandle === null) {
      const jitter = Math.floor(ACTIVITY_DEFAULT_FLUSH_MS * (0.8 + Math.random() * 0.4));
      this.scheduleFlush(jitter);
    }

    return record.action ?? null;
  }

  private clearTimers(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.idleHandle !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(this.idleHandle);
      this.idleHandle = null;
    }
  }

  private scheduleFlush(delayMs: number): void {
    if (this.flushTimer !== null || this.terminated !== null || !this.policy) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (this.terminated !== null || !this.policy) return;
      if (this.now() >= this.policy.leaseUntilMs || this.now() >= this.policy.expiresAtMs) {
        this.terminate('lease_expired');
        return;
      }
      if (typeof requestIdleCallback === 'function') {
        this.idleHandle = requestIdleCallback(
          () => {
            this.idleHandle = null;
            void this.flush('scheduled');
          },
          { timeout: ACTIVITY_IDLE_TIMEOUT_MS },
        );
      } else {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null;
          void this.flush('fallback');
        }, ACTIVITY_FALLBACK_TIMER_MS);
      }
    }, Math.min(delayMs, ACTIVITY_MAX_DELAY_MS));
  }

  private buildBatch(): { payload: ActivityBatchPayload; sentEvents: ActivityEventRecord[]; sentLost: ActivityLossRange[] } | null {
    if (!this.policy || (this.events.length === 0 && this.lost.length === 0)) return null;

    const batchEvents: ActivityEventRecord[] = [];
    const basePayload: ActivityBatchPayload = {
      v: 1,
      policy: this.policy.policy,
      build: this.policy.build,
      sessionAlias: this.policy.sessionAlias,
      tab: this.tabId,
      doc: this.docId,
      batch: randomUuidV4(),
      sentMs: this.now(),
      lost: [...this.lost],
      events: batchEvents,
    };

    const limit = Math.min(ACTIVITY_MAX_EVENTS_PER_BATCH, this.events.length);
    for (let i = 0; i < limit; i += 1) {
      batchEvents.push(this.events[i]!);
      if (utf8Bytes(JSON.stringify(basePayload)) > ACTIVITY_MAX_BATCH_BYTES) {
        batchEvents.pop();
        break;
      }
    }

    if (batchEvents.length === 0 && basePayload.lost.length === 0) {
      // Single oversized event: drop and record loss.
      const [oversized] = this.events.splice(0, 1);
      if (oversized) {
        this.approxBytes = Math.max(0, this.approxBytes - utf8Bytes(JSON.stringify(oversized)));
        this.recordLoss('payload_too_large', oversized.seq);
      }
      return null;
    }
    if (batchEvents.length === 0) {
      // Only loss ranges fit; send them without consuming events.
      const sentLost = this.lost.splice(0, this.lost.length);
      return { payload: basePayload, sentEvents: [], sentLost };
    }

    const sentEvents = this.events.splice(0, batchEvents.length);
    for (const ev of sentEvents) {
      this.approxBytes = Math.max(0, this.approxBytes - utf8Bytes(JSON.stringify(ev)));
    }
    const sentLost = this.lost.splice(0, this.lost.length);
    return { payload: basePayload, sentEvents, sentLost };
  }

  async flush(reason: string): Promise<void> {
    if (this.terminated !== null || !this.policy) return;
    if (this.now() >= this.policy.leaseUntilMs || this.now() >= this.policy.expiresAtMs) {
      this.terminate('lease_expired');
      return;
    }
    if (reason === 'pagehide' || reason === 'hidden') {
      if (this.inFlight) return;
      this.flushLifecycle();
      return;
    }
    if (this.inFlight) return;
    const built = this.buildBatch();
    if (!built) return;

    this.inFlight = true;
    try {
      const res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(built.payload),
        credentials: 'same-origin',
        cache: 'no-store',
        priority: 'low',
      } as RequestInit);

      if (res.status === 200) {
        let body: unknown = null;
        try {
          body = await res.json();
        } catch {
          body = null;
        }
        const policyNow = this.policy;
        if (!policyNow) return;
        const receipt = parseReceipt(body, built.payload.batch, policyNow.expiresAtMs, this.now());
        if (receipt.leaseUntilMs === null) {
          // Unknown/invalid receipt: unacknowledged, never extends the lease, requeue for dedupe.
          this.unacknowledgedCount += 1;
          this.requeue(built.sentEvents, built.sentLost);
          this.retryAttempt += 1;
          this.backoffOrExpire();
        } else {
          this.retryAttempt = 0;
          const maxSeq = built.sentEvents[built.sentEvents.length - 1]?.seq ?? this.lastAckSeq;
          this.lastAckSeq = Math.max(this.lastAckSeq, maxSeq);
          const extended = this.extendLease(
            receipt.leaseUntilMs,
            receipt.policy ?? policyNow.policy,
            this.now(),
          );
          if (!extended) return;
        }
      } else if (res.status === 400 || res.status === 413) {
        this.retryAttempt = 0;
        for (const ev of built.sentEvents) this.recordLoss('schema_rejected', ev.seq);
        this.rejectedCount += built.sentEvents.length;
      } else if (res.status === 409) {
        this.terminate('context_mismatch');
      } else if (res.status === 401 || res.status === 403) {
        this.terminate('unauthorized');
      } else if (res.status === 422) {
        this.terminate('schema_rejected');
      } else if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
        if (res.status === 429) this.rateLimitedCount += 1;
        this.requeue(built.sentEvents, built.sentLost);
        const retryHeader = Number(res.headers.get('retry-after') ?? '0');
        this.backoffOrExpire(
          Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader * 1_000 : undefined,
        );
      } else {
        this.unacknowledgedCount += 1;
        this.requeue(built.sentEvents, built.sentLost);
        this.backoffOrExpire();
      }
    } catch {
      if (this.terminated === null && this.policy) {
        this.offlineCount += 1;
        this.requeue(built.sentEvents, built.sentLost);
        this.backoffOrExpire();
      }
    } finally {
      this.inFlight = false;
      if (this.terminated === null && this.policy && this.events.length > 0 && this.retryAttempt === 0) {
        this.scheduleFlush(ACTIVITY_FALLBACK_TIMER_MS);
      }
    }
  }

  private backoffOrExpire(explicitMs?: number): void {
    if (!this.policy || this.terminated !== null) return;
    const now = this.now();
    const remaining = Math.min(this.policy.leaseUntilMs, this.policy.expiresAtMs) - now;
    if (remaining <= 0) {
      this.terminate('lease_expired');
      return;
    }
    const base =
      explicitMs ??
      (ACTIVITY_RETRY_BACKOFF_MS[Math.min(this.retryAttempt, ACTIVITY_RETRY_BACKOFF_MS.length - 1)] ??
        9_000);
    const delay = base + Math.floor(Math.random() * 500);
    if (delay >= remaining) {
      // The next retry cannot happen inside the lease: stay active until expiry, then stop permanently.
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.terminate('lease_expired');
      }, remaining);
      return;
    }
    this.scheduleFlush(delay);
  }

  private requeue(events: ActivityEventRecord[], lost: ActivityLossRange[]): void {
    this.events = [...events, ...this.events].slice(0, ACTIVITY_QUEUE_MAX_EVENTS);
    this.lost = [...lost, ...this.lost].slice(0, ACTIVITY_MAX_LOSS_RANGES);
    this.approxBytes = this.events.reduce((sum, ev) => sum + utf8Bytes(JSON.stringify(ev)), 0);
  }

  private flushLifecycle(): void {
    if (!this.policy) return;
    if (this.now() >= this.policy.leaseUntilMs || this.now() >= this.policy.expiresAtMs) {
      this.terminate('lease_expired');
      return;
    }
    const built = this.buildBatch();
    if (!built) return;
    const body = JSON.stringify(built.payload);
    const bytes = utf8Bytes(body);
    void this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      credentials: 'same-origin',
      keepalive: bytes <= ACTIVITY_MAX_BATCH_BYTES,
    } as RequestInit).catch(() => {
      try {
        if (
          typeof navigator !== 'undefined' &&
          typeof navigator.sendBeacon === 'function' &&
          bytes <= ACTIVITY_MAX_BATCH_BYTES
        ) {
          navigator.sendBeacon(this.endpoint, new Blob([body], { type: 'application/json' }));
        }
      } catch {
        // Best effort on unload.
      }
    });
  }
}
