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
  onStop?: (reason: string) => void;
  onPolicyUpdate?: (policy: ActivityPolicyState) => void;
}

const HIGH_PRIORITY_KINDS = new Set(['error', 'result', 'validation']);

function utf8Bytes(str: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).byteLength;
  return str.length;
}

/**
 * Pure bounded in-memory activity queue and lifecycle dispatcher.
 * - Caps memory at 128 events / 64 KiB; drops oldest low-priority event on overflow with a gap record.
 * - Schedules normal flushes after paint via `requestIdleCallback` (1,500 ms) or 250 ms fallback.
 * - Enforces full HTTP status state machine (200/400/401/403/409/413/422/429/502/503/504).
 */
export class ActivityQueue {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onStop: ((reason: string) => void) | undefined;
  private readonly onPolicyUpdate: ((policy: ActivityPolicyState) => void) | undefined;
  private readonly docId: string;
  private tabId: string;

  private policy: ActivityPolicyState | null = null;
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

  constructor(opts: ActivityQueueOptions) {
    this.endpoint = opts.endpoint ?? '/telemetry/activity';
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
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
      inFlight: this.inFlight,
      active: this.policy !== null && this.policy.mode !== 'off',
    };
  }

  setTabId(tabId: string): void {
    this.tabId = tabId;
  }

  start(policy: ActivityPolicyState): void {
    this.policy = policy.mode === 'off' ? null : { ...policy };
  }

  stop(reason: string): void {
    this.clearTimers();
    this.policy = null;
    this.events = [];
    this.approxBytes = 0;
    this.lost = [];
    this.onStop?.(reason);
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
    if (!this.policy || this.policy.mode === 'off') return null;
    const now = Date.now();
    if (now >= this.policy.leaseUntilMs || now >= this.policy.expiresAtMs) {
      this.stop('lease_expired');
      return null;
    }

    this.seq += 1;
    const record: ActivityEventRecord = {
      ...draft,
      seq: this.seq,
      wallMs: now,
      monoMs: typeof performance !== 'undefined' ? Math.max(0, performance.now()) : 0,
      detail: draft.detail ?? {},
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
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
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
      sentMs: Date.now(),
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

    const sentEvents = this.events.splice(0, batchEvents.length);
    for (const ev of sentEvents) {
      this.approxBytes = Math.max(0, this.approxBytes - utf8Bytes(JSON.stringify(ev)));
    }
    const sentLost = this.lost.splice(0, this.lost.length);
    return { payload: basePayload, sentEvents, sentLost };
  }

  async flush(reason: string): Promise<void> {
    if (this.inFlight || !this.policy) return;
    if (reason === 'pagehide' || reason === 'hidden') {
      this.flushLifecycle();
      return;
    }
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
        this.retryAttempt = 0;
        const maxSeq = built.sentEvents[built.sentEvents.length - 1]?.seq ?? this.lastAckSeq;
        this.lastAckSeq = Math.max(this.lastAckSeq, maxSeq);
        try {
          const receipt = (await res.json()) as {
            leaseUntilMs?: number;
            policy?: number;
          };
          if (this.policy && typeof receipt.leaseUntilMs === 'number' && receipt.leaseUntilMs > 0) {
            this.policy = {
              ...this.policy,
              leaseUntilMs: receipt.leaseUntilMs,
              policy: receipt.policy ?? this.policy.policy,
            };
            this.onPolicyUpdate?.(this.policy);
          }
        } catch {
          // Ignore malformed receipt body; batch was already acknowledged 200.
        }
      } else if (res.status === 400 || res.status === 413) {
        this.retryAttempt = 0;
        for (const ev of built.sentEvents) this.recordLoss('schema_rejected', ev.seq);
      } else if (res.status === 409) {
        this.stop('context_mismatch');
      } else if (res.status === 401 || res.status === 403 || res.status === 422) {
        this.stop(res.status === 422 ? 'schema_rejected' : 'unauthorized');
      } else if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
        // Requeue for bounded backoff retry within lease.
        this.requeue(built.sentEvents, built.sentLost);
        const retryHeader = Number(res.headers.get('retry-after') ?? '0');
        const backoff =
          Number.isFinite(retryHeader) && retryHeader > 0
            ? retryHeader * 1_000
            : (ACTIVITY_RETRY_BACKOFF_MS[Math.min(this.retryAttempt, ACTIVITY_RETRY_BACKOFF_MS.length - 1)] ?? 9_000);
        this.retryAttempt += 1;
        this.scheduleFlush(backoff + Math.floor(Math.random() * 500));
      }
    } catch {
      this.requeue(built.sentEvents, built.sentLost);
      const backoff =
        ACTIVITY_RETRY_BACKOFF_MS[Math.min(this.retryAttempt, ACTIVITY_RETRY_BACKOFF_MS.length - 1)] ?? 9_000;
      this.retryAttempt += 1;
      this.scheduleFlush(backoff);
    } finally {
      this.inFlight = false;
      if (this.events.length > 0 && this.policy && this.retryAttempt === 0) {
        this.scheduleFlush(ACTIVITY_FALLBACK_TIMER_MS);
      }
    }
  }

  private requeue(events: ActivityEventRecord[], lost: ActivityLossRange[]): void {
    this.events = [...events, ...this.events].slice(0, ACTIVITY_QUEUE_MAX_EVENTS);
    this.lost = [...lost, ...this.lost].slice(0, ACTIVITY_MAX_LOSS_RANGES);
    this.approxBytes = this.events.reduce((sum, ev) => sum + utf8Bytes(JSON.stringify(ev)), 0);
  }

  private flushLifecycle(): void {
    const built = this.buildBatch();
    if (!built) return;
    const body = JSON.stringify(built.payload);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function' && utf8Bytes(body) <= ACTIVITY_MAX_BATCH_BYTES) {
        const ok = navigator.sendBeacon(
          this.endpoint,
          new Blob([body], { type: 'application/json' }),
        );
        if (ok) return;
      }
    } catch {
      // Fallback to keepalive fetch below.
    }
    void this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => undefined);
  }
}
