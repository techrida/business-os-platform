import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import https from 'node:https';

import {
  ACTIVITY_SERVICE_FLUSH_BATCH,
  ACTIVITY_SERVICE_FLUSH_MS,
  ACTIVITY_SERVICE_QUEUE_MAX_BYTES,
  ACTIVITY_SERVICE_QUEUE_MAX_FACTS,
  ACTIVITY_SERVICE_SHUTDOWN_DEADLINE_MS,
} from '@bos/contracts/constants';
import type { ServiceFact } from '@bos/contracts';

import {
  projectReleaseMarker,
  sanitizeServiceFact,
  type ReleaseManifest,
  type ServiceFactDraft,
} from './projection.js';

export interface ServiceFactWriterOptions {
  sink: (facts: readonly ServiceFact[]) => Promise<void>;
  maxFacts?: number;
  maxBytes?: number;
  flushBatch?: number;
  flushMs?: number;
  /** Bounded retries per batch after the first failed attempt (default 1). */
  maxRetries?: number;
  /** Optional delay between retry attempts; defaults to 0 so flushes never hold a timer. */
  retryDelayMs?: number;
  /** Called when facts are dropped (overflow, sink failure or shutdown deadline). */
  onDrop?: (count: number) => void;
  /** Effective-policy check right before a batch is sent (kill switch / expiry / mode). */
  gate?: (facts: readonly ServiceFact[]) => boolean | Promise<boolean>;
}

/**
 * Bounded asynchronous diagnostics fact writer for API, Worker and Next server runtimes.
 * Scrubs every field before queueing, never blocks business transactions, and tracks
 * unflushed/dropped counts explicitly.
 */
export class ServiceFactWriter {
  private readonly sink: (facts: readonly ServiceFact[]) => Promise<void>;
  private readonly maxFacts: number;
  private readonly maxBytes: number;
  private readonly flushBatch: number;
  private readonly flushMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly onDrop: ((count: number) => void) | undefined;
  private readonly gate:
    ((facts: readonly ServiceFact[]) => boolean | Promise<boolean>) | undefined;
  private queue: ServiceFact[] = [];
  private approxBytes = 0;
  private dropped = 0;
  private sent = 0;
  private failed = 0;
  private retried = 0;
  private scrubbed = 0;
  private flushing = false;
  private inFlightCount = 0;
  private abandonedBatch = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: ServiceFactWriterOptions) {
    this.sink = opts.sink;
    this.maxFacts = opts.maxFacts ?? ACTIVITY_SERVICE_QUEUE_MAX_FACTS;
    this.maxBytes = opts.maxBytes ?? ACTIVITY_SERVICE_QUEUE_MAX_BYTES;
    this.flushBatch = opts.flushBatch ?? ACTIVITY_SERVICE_FLUSH_BATCH;
    this.flushMs = opts.flushMs ?? ACTIVITY_SERVICE_FLUSH_MS;
    this.maxRetries = Math.max(0, Math.min(5, opts.maxRetries ?? 1));
    this.retryDelayMs = Math.max(0, opts.retryDelayMs ?? 0);
    this.onDrop = opts.onDrop;
    this.gate = opts.gate;
  }

  get stats(): {
    queued: number;
    approxBytes: number;
    dropped: number;
    sent: number;
    failed: number;
    retried: number;
    scrubbed: number;
    inFlight: boolean;
  } {
    return {
      queued: this.queue.length,
      approxBytes: this.approxBytes,
      dropped: this.dropped,
      sent: this.sent,
      failed: this.failed,
      retried: this.retried,
      scrubbed: this.scrubbed,
      inFlight: this.flushing,
    };
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flush();
    }, this.flushMs);
    this.timer.unref?.();
  }

  enqueue(fact: ServiceFactDraft): void {
    let sanitized: ReturnType<typeof sanitizeServiceFact>;
    try {
      sanitized = sanitizeServiceFact(fact);
    } catch {
      this.recordDrop(1);
      return;
    }
    const record = sanitized.fact;
    if (sanitized.scrubbed > 0) this.scrubbed += sanitized.scrubbed;
    const size = Buffer.byteLength(JSON.stringify(record), 'utf8');
    if (this.queue.length >= this.maxFacts || this.approxBytes + size > this.maxBytes) {
      this.recordDrop(1);
      return;
    }
    this.queue.push(record);
    this.approxBytes += size;
    if (this.queue.length >= this.flushBatch) {
      void this.flush();
    }
  }

  private recordDrop(count: number): void {
    this.dropped += count;
    this.onDrop?.(count);
  }

  async flush(): Promise<void> {
    if (this.flushing || this.queue.length === 0) return;
    this.flushing = true;
    const batch = this.queue.splice(0, this.flushBatch);
    this.inFlightCount = batch.length;
    this.abandonedBatch = false;
    const bytes = batch.reduce(
      (sum, fact) => sum + Buffer.byteLength(JSON.stringify(fact), 'utf8'),
      0,
    );
    this.approxBytes = Math.max(0, this.approxBytes - bytes);
    try {
      if (this.gate) {
        let allowed = false;
        try {
          allowed = await this.gate(batch);
        } catch {
          allowed = false;
        }
        if (!allowed) {
          this.failed += batch.length;
          this.recordDrop(batch.length);
          return;
        }
      }
      let delivered = false;
      const attempts = 1 + this.maxRetries;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (attempt > 0) {
          this.retried += batch.length;
          if (this.retryDelayMs > 0) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, this.retryDelayMs);
              timer.unref?.();
            });
          }
        }
        try {
          await this.sink(batch);
          delivered = true;
          break;
        } catch {
          // Bounded retry; never log the sink error (it may contain a URL/credential).
        }
      }
      if (this.abandonedBatch) return;
      if (delivered) {
        this.sent += batch.length;
      } else {
        this.failed += batch.length;
        this.recordDrop(batch.length);
      }
    } finally {
      this.flushing = false;
      this.inFlightCount = 0;
      this.abandonedBatch = false;
    }
  }

  async shutdown(deadlineMs = ACTIVITY_SERVICE_SHUTDOWN_DEADLINE_MS): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const deadline = Date.now() + Math.max(0, deadlineMs);
    while (this.queue.length > 0 && Date.now() < deadline) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), remaining);
        timer.unref?.();
      });
      const result = await Promise.race([this.flush().then(() => 'flushed' as const), timedOut]);
      if (timer) clearTimeout(timer);
      if (result === 'timeout') {
        if (this.flushing && this.inFlightCount > 0) {
          this.abandonedBatch = true;
          const lost = this.inFlightCount;
          this.inFlightCount = 0;
          this.failed += lost;
          this.recordDrop(lost);
        }
        break;
      }
    }
    if (this.queue.length > 0) {
      const remaining = this.queue.length;
      this.queue = [];
      this.approxBytes = 0;
      this.recordDrop(remaining);
    }
  }
}

export interface ServiceFactSinkConfig {
  ingestUrl: string;
  mtlsCertFile?: string | undefined;
  mtlsKeyFile?: string | undefined;
  mtlsCaFile?: string | undefined;
  timeoutMs?: number;
  service?: string | undefined;
}

/** True only for an https URL with all three mTLS certificate file paths present. */
export function hasValidServiceFactSinkConfig(cfg: {
  ingestUrl?: string | undefined;
  mtlsCertFile?: string | undefined;
  mtlsKeyFile?: string | undefined;
  mtlsCaFile?: string | undefined;
}): boolean {
  if (!cfg.ingestUrl || !cfg.mtlsCertFile || !cfg.mtlsKeyFile || !cfg.mtlsCaFile) return false;
  try {
    return new URL('/internal/activity/v1/facts', cfg.ingestUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Bounded private HTTPS mTLS sink for service facts: POST `{ v: 1, facts }` to
 * `/internal/activity/v1/facts` on the API's internal listener. HTTPS and all three certificate
 * files (client cert, key and CA) are mandatory; any other configuration fails closed before a
 * request is made. No user access token is sent. Non-2xx or transport errors reject with a
 * generic error so the writer counts drops without logging payloads.
 */
export function createHttpServiceFactSink(
  cfg: ServiceFactSinkConfig,
): (facts: readonly ServiceFact[]) => Promise<void> {
  if (!hasValidServiceFactSinkConfig(cfg)) {
    return async () => Promise.reject(new Error('service_fact_sink_unavailable'));
  }
  let target: URL;
  try {
    target = new URL('/internal/activity/v1/facts', cfg.ingestUrl);
  } catch {
    return async () => Promise.reject(new Error('service_fact_sink_unavailable'));
  }
  const timeoutMs = Math.max(50, Math.min(10_000, cfg.timeoutMs ?? 2_000));
  let tlsOptions: https.AgentOptions;
  try {
    tlsOptions = {
      cert: readFileSync(cfg.mtlsCertFile!),
      key: readFileSync(cfg.mtlsKeyFile!),
      ca: readFileSync(cfg.mtlsCaFile!),
      rejectUnauthorized: true,
    };
  } catch {
    return async () => Promise.reject(new Error('service_fact_sink_unavailable'));
  }
  const agent = new https.Agent({ keepAlive: true, maxSockets: 2, ...tlsOptions });

  return (facts: readonly ServiceFact[]): Promise<void> =>
    new Promise((resolve, reject) => {
      if (facts.length === 0) {
        resolve();
        return;
      }
      const payload = Buffer.from(JSON.stringify({ v: 1, facts }), 'utf8');
      const req = https.request(
        target,
        {
          method: 'POST',
          agent,
          timeout: timeoutMs,
          headers: {
            'content-type': 'application/json',
            'content-length': String(payload.byteLength),
            ...(cfg.service ? { 'x-bos-activity-service': cfg.service } : {}),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => {
            const status = res.statusCode ?? 500;
            if (status >= 200 && status < 300) resolve();
            else reject(new Error('service_fact_sink_status'));
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('service_fact_sink_timeout')));
      req.on('error', () => reject(new Error('service_fact_sink_error')));
      req.end(payload);
    });
}

export interface ServiceFactPolicyGate {
  /** Synchronous last-known effective policy check used at emit time (fail closed when false). */
  canEmit: (fact: ServiceFact) => boolean;
  /** Authoritative effective policy check right before a batch is sent (kill switch / expiry). */
  canSend: (facts: readonly ServiceFact[]) => boolean | Promise<boolean>;
}

export interface StartServiceFactsOptions {
  service: ServiceFact['service'];
  environment: string;
  build: string;
  mode: 'off' | 'structured' | 'synthetic';
  sink?: (facts: readonly ServiceFact[]) => Promise<void>;
  ingestUrl?: string | undefined;
  mtlsCertFile?: string | undefined;
  mtlsKeyFile?: string | undefined;
  mtlsCaFile?: string | undefined;
  manifest?: ReleaseManifest | null | undefined;
  emitReleaseMarker?: boolean;
  policyGate?: ServiceFactPolicyGate;
  maxFacts?: number;
  maxBytes?: number;
  flushBatch?: number;
  flushMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
}

export interface ActiveServiceFacts {
  service: ServiceFact['service'];
  environment: string;
  build: string;
  writer: ServiceFactWriter;
  stop: () => Promise<void>;
}

interface RegistryEntry {
  service: ServiceFact['service'];
  environment: string;
  build: string;
  writer: ServiceFactWriter;
  policyGate: ServiceFactPolicyGate | undefined;
}

const REGISTRY_KEY = Symbol.for('bos.activity-server.active-facts');
type GlobalWithRegistry = typeof globalThis & {
  [REGISTRY_KEY]?: Map<string, RegistryEntry>;
};

function registry(): Map<string, RegistryEntry> {
  const g = globalThis as GlobalWithRegistry;
  if (!g[REGISTRY_KEY]) g[REGISTRY_KEY] = new Map();
  return g[REGISTRY_KEY];
}

function allowedAtEmit(gate: ServiceFactPolicyGate | undefined, fact: ServiceFact): boolean {
  if (!gate) return true;
  try {
    return gate.canEmit(fact) === true;
  } catch {
    return false;
  }
}

/**
 * Starts the per-process diagnostics writer for one service when the global diagnostics mode is
 * on and the /facts transport is https with all three mTLS files (or a test sink is supplied).
 * Off is a strict no-op (no timer, no writer, no release marker). Emits a trusted release
 * marker fact from startup metadata only when the effective policy gate allows it.
 */
export function startActiveServiceFacts(opts: StartServiceFactsOptions): ActiveServiceFacts | null {
  if (opts.mode === 'off') {
    registry().delete(opts.service);
    return null;
  }
  if (!opts.sink && !hasValidServiceFactSinkConfig(opts)) {
    registry().delete(opts.service);
    return null;
  }
  const sink =
    opts.sink ??
    createHttpServiceFactSink({
      ingestUrl: opts.ingestUrl!,
      mtlsCertFile: opts.mtlsCertFile,
      mtlsKeyFile: opts.mtlsKeyFile,
      mtlsCaFile: opts.mtlsCaFile,
      service: opts.service,
    });
  const writer = new ServiceFactWriter({
    sink,
    ...(opts.policyGate
      ? { gate: (facts: readonly ServiceFact[]) => opts.policyGate!.canSend(facts) }
      : {}),
    ...(opts.maxFacts !== undefined ? { maxFacts: opts.maxFacts } : {}),
    ...(opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
    ...(opts.flushBatch !== undefined ? { flushBatch: opts.flushBatch } : {}),
    ...(opts.flushMs !== undefined ? { flushMs: opts.flushMs } : {}),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.retryDelayMs !== undefined ? { retryDelayMs: opts.retryDelayMs } : {}),
  });
  const entry: RegistryEntry = {
    service: opts.service,
    environment: opts.environment,
    build: opts.build,
    writer,
    policyGate: opts.policyGate,
  };
  registry().set(opts.service, entry);
  writer.start();
  if (opts.emitReleaseMarker !== false) {
    const marker = projectReleaseMarker({
      service: opts.service,
      environment: opts.environment,
      build: opts.build,
      ...(opts.manifest?.webBuild !== undefined ? { webBuild: opts.manifest.webBuild } : {}),
      ...(opts.manifest?.apiBuild !== undefined ? { apiBuild: opts.manifest.apiBuild } : {}),
      ...(opts.manifest?.workerBuild !== undefined
        ? { workerBuild: opts.manifest.workerBuild }
        : {}),
      ...(opts.manifest?.profile !== undefined ? { profile: opts.manifest.profile } : {}),
      ...(opts.manifest?.gitSha !== undefined ? { gitSha: opts.manifest.gitSha } : {}),
    });
    const sanitized = sanitizeServiceFact(marker).fact;
    if (allowedAtEmit(opts.policyGate, sanitized)) writer.enqueue(marker);
  }
  return {
    service: opts.service,
    environment: opts.environment,
    build: opts.build,
    writer,
    stop: async () => {
      await writer.shutdown();
      if (registry().get(opts.service)?.writer === writer) registry().delete(opts.service);
    },
  };
}

export type ActiveServiceFactInput = Omit<
  ServiceFactDraft,
  'service' | 'environment' | 'build' | 'occurredAtMs' | 'scoped'
> &
  Partial<
    Pick<ServiceFactDraft, 'service' | 'environment' | 'build' | 'occurredAtMs' | 'scoped'>
  > & {
    /** Explicit opt-in proof for user-scoped facts; required when `scoped` is true. */
    optIn?: boolean;
  };

/**
 * Enqueues a fact through the active instrumentation writer, filling the trusted service /
 * environment / build envelope. Returns false when diagnostics is off/unconfigured, the
 * effective policy gate rejects it, or a scoped fact lacks optIn=true. The send-time gate
 * rechecks effective policy (including kill switch) right before the network request.
 */
export function emitActiveServiceFact(
  fact: ActiveServiceFactInput,
  service?: ServiceFact['service'],
): boolean {
  const reg = registry();
  const targetService = service ?? fact.service;
  const entry = targetService
    ? reg.get(targetService)
    : reg.size === 1
      ? reg.values().next().value
      : undefined;
  if (!entry) return false;
  const { optIn, ...rest } = fact;
  if (optIn === false) return false;
  const scoped = rest.scoped ?? false;
  if (scoped && optIn !== true) return false;
  const draft: ServiceFactDraft = {
    ...rest,
    service: entry.service,
    environment: entry.environment,
    build: entry.build,
    occurredAtMs: rest.occurredAtMs ?? Date.now(),
    scoped,
  };
  const sanitized = sanitizeServiceFact(draft).fact;
  if (!allowedAtEmit(entry.policyGate, sanitized)) return false;
  entry.writer.enqueue(draft);
  return true;
}

export const recordServiceFact = emitActiveServiceFact;

export function getActiveServiceFacts(
  service?: ServiceFact['service'],
): ActiveServiceFacts | undefined {
  const entry = service ? registry().get(service) : registry().values().next().value;
  if (!entry) return undefined;
  return {
    service: entry.service,
    environment: entry.environment,
    build: entry.build,
    writer: entry.writer,
    stop: async () => {
      await entry.writer.shutdown();
      if (registry().get(entry.service)?.writer === entry.writer) registry().delete(entry.service);
    },
  };
}

/** Stops and clears every active writer (tests/tools). */
export async function stopAllActiveServiceFacts(): Promise<void> {
  const entries = [...registry().values()];
  registry().clear();
  await Promise.all(entries.map((entry) => entry.writer.shutdown()));
}

export function __resetActiveServiceFactsForTests(): void {
  registry().clear();
}
