import { randomUUID } from 'node:crypto';

import {
  ACTIVITY_SERVICE_FLUSH_BATCH,
  ACTIVITY_SERVICE_FLUSH_MS,
  ACTIVITY_SERVICE_QUEUE_MAX_BYTES,
  ACTIVITY_SERVICE_QUEUE_MAX_FACTS,
  ACTIVITY_SERVICE_SHUTDOWN_DEADLINE_MS,
} from '@bos/contracts/constants';
import type { ServiceFact } from '@bos/contracts';

/** Classify known stale-deployment Server Action errors without logging raw stderr. */
export function classifyServerError(err: unknown): {
  stage: 'action_missing' | 'exception';
  code: string;
} {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (/Failed to find Server Action/i.test(msg)) {
    return { stage: 'action_missing', code: 'stale_deployment_action_missing' };
  }
  return { stage: 'exception', code: err instanceof Error ? err.name.slice(0, 64) : 'error' };
}

export interface ServiceFactWriterOptions {
  sink: (facts: readonly ServiceFact[]) => Promise<void>;
  maxFacts?: number;
  maxBytes?: number;
  flushBatch?: number;
  flushMs?: number;
}

/**
 * Bounded asynchronous diagnostics fact writer for API, Worker and Next server runtimes.
 * Never blocks business transactions; tracks unflushed/dropped counts explicitly.
 */
export class ServiceFactWriter {
  private readonly sink: (facts: readonly ServiceFact[]) => Promise<void>;
  private readonly maxFacts: number;
  private readonly maxBytes: number;
  private readonly flushBatch: number;
  private readonly flushMs: number;
  private queue: ServiceFact[] = [];
  private approxBytes = 0;
  private dropped = 0;
  private flushing = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: ServiceFactWriterOptions) {
    this.sink = opts.sink;
    this.maxFacts = opts.maxFacts ?? ACTIVITY_SERVICE_QUEUE_MAX_FACTS;
    this.maxBytes = opts.maxBytes ?? ACTIVITY_SERVICE_QUEUE_MAX_BYTES;
    this.flushBatch = opts.flushBatch ?? ACTIVITY_SERVICE_FLUSH_BATCH;
    this.flushMs = opts.flushMs ?? ACTIVITY_SERVICE_FLUSH_MS;
  }

  get stats() {
    return {
      queued: this.queue.length,
      approxBytes: this.approxBytes,
      dropped: this.dropped,
    };
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flush();
    }, this.flushMs);
    this.timer.unref?.();
  }

  enqueue(fact: Omit<ServiceFact, 'v' | 'sourceEventId'> & { sourceEventId?: string }): void {
    const record: ServiceFact = {
      ...fact,
      v: 1,
      sourceEventId: fact.sourceEventId ?? randomUUID(),
    };
    const size = Buffer.byteLength(JSON.stringify(record), 'utf8');
    if (this.queue.length >= this.maxFacts || this.approxBytes + size > this.maxBytes) {
      this.dropped += 1;
      return;
    }
    this.queue.push(record);
    this.approxBytes += size;
    if (this.queue.length >= this.flushBatch) {
      void this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.flushing || this.queue.length === 0) return;
    this.flushing = true;
    const batch = this.queue.splice(0, this.flushBatch);
    const bytes = batch.reduce((s, f) => s + Buffer.byteLength(JSON.stringify(f), 'utf8'), 0);
    this.approxBytes = Math.max(0, this.approxBytes - bytes);
    try {
      await this.sink(batch);
    } catch {
      this.dropped += batch.length;
    } finally {
      this.flushing = false;
    }
  }

  async shutdown(deadlineMs = ACTIVITY_SERVICE_SHUTDOWN_DEADLINE_MS): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const deadline = Date.now() + deadlineMs;
    while (this.queue.length > 0 && Date.now() < deadline) {
      await this.flush();
    }
    if (this.queue.length > 0) {
      this.dropped += this.queue.length;
      this.queue = [];
      this.approxBytes = 0;
    }
  }
}
