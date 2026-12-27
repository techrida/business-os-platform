// OAuth state for the MCP bridge: pending sign-in sessions, registered public clients and one-time
// MCP authorization codes. Production keeps them in Valkey so every API replica sees the same
// state; tests and local runs use the bounded TTL map below.
import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Redis, type RedisOptions } from 'ioredis';

import type { CoreConfig } from '../../platform/config/config';
import { redisOptionsFromUrl } from '../../platform/queue/redis-options';

/** DI token for the state store. Override it in tests with MemoryMcpStateStore. */
export const MCP_STATE_STORE = Symbol('MCP_STATE_STORE');

/** Cap on the in-memory store so a flood of clients or states cannot grow memory without bound. */
export const MCP_STATE_MAX_ENTRIES = 10_000;

export abstract class McpStateStore {
  abstract get<T>(key: string): Promise<T | undefined>;
  abstract set<T>(key: string, value: T, ttlSeconds?: number): Promise<void>;
  /** Reads and deletes atomically: one-time sessions, codes and clients never replay. */
  abstract take<T>(key: string): Promise<T | undefined>;
}

interface MemoryEntry {
  readonly json: string;
  readonly expiresAt: number | undefined;
}

/**
 * Bounded TTL Map for local runs and tests. Expired entries are dropped on access and before a
 * growth; at the cap the oldest insertion is evicted. Values are JSON-encoded like Valkey's, so
 * callers get a fresh object and the two stores behave alike.
 */
export class MemoryMcpStateStore extends McpStateStore {
  private readonly entries = new Map<string, MemoryEntry>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly maxEntries: number = MCP_STATE_MAX_ENTRIES,
  ) {
    super();
  }

  private purgeExpired(at: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt !== undefined && entry.expiresAt <= at) this.entries.delete(key);
    }
  }

  private read<T>(entry: MemoryEntry, at: number): T | undefined {
    if (entry.expiresAt !== undefined && entry.expiresAt <= at) return undefined;
    return JSON.parse(entry.json) as T;
  }

  get<T>(key: string): Promise<T | undefined> {
    const at = this.now();
    const entry = this.entries.get(key);
    if (entry === undefined) return Promise.resolve(undefined);
    const value = this.read<T>(entry, at);
    if (value === undefined) this.entries.delete(key);
    return Promise.resolve(value);
  }

  set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    const at = this.now();
    if (!this.entries.has(key) && this.entries.size >= this.maxEntries) {
      this.purgeExpired(at);
      if (this.entries.size >= this.maxEntries) {
        const oldest = this.entries.keys().next();
        if (oldest.done !== true) this.entries.delete(oldest.value);
      }
    }
    const expiresAt = ttlSeconds === undefined ? undefined : at + Math.max(1, ttlSeconds) * 1000;
    this.entries.set(key, { json: JSON.stringify(value), expiresAt });
    return Promise.resolve();
  }

  take<T>(key: string): Promise<T | undefined> {
    const at = this.now();
    const entry = this.entries.get(key);
    if (entry === undefined) return Promise.resolve(undefined);
    this.entries.delete(key);
    return Promise.resolve(this.read<T>(entry, at));
  }
}

const KEY_PREFIX = 'bos:mcp:oauth:';
const CONNECT_TIMEOUT_MS = 2_000;
const TAKE_IF_PRESENT =
  "local v = redis.call('GET', KEYS[1]) if v then redis.call('DEL', KEYS[1]) end return v";

/** Valkey-backed state: SET/GET and an atomic GET+DEL for one-time values. Lazy: boot needs no Valkey. */
@Injectable()
export class ValkeyMcpStateStore extends McpStateStore implements OnApplicationShutdown {
  private readonly redis: Redis;

  constructor(config: Pick<CoreConfig, 'VALKEY_URL'> | string) {
    super();
    const url = typeof config === 'string' ? config : config.VALKEY_URL;
    this.redis = new Redis({
      ...(redisOptionsFromUrl(url) as RedisOptions),
      lazyConnect: true,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 2,
      connectTimeout: CONNECT_TIMEOUT_MS,
      commandTimeout: CONNECT_TIMEOUT_MS,
      replyMapping: 'legacy',
    });
    // Without a listener ioredis prints the whole error; the request already answers 5xx.
    this.redis.on('error', () => undefined);
  }

  private async command<T>(run: (redis: Redis) => Promise<T>): Promise<T> {
    if (this.redis.status === 'wait') await this.redis.connect();
    return run(this.redis);
  }

  async get<T>(key: string): Promise<T | undefined> {
    const raw = await this.command((redis) => redis.get(`${KEY_PREFIX}${key}`));
    if (raw === null) return undefined;
    return JSON.parse(raw) as T;
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    const fullKey = `${KEY_PREFIX}${key}`;
    const json = JSON.stringify(value);
    if (ttlSeconds === undefined) {
      await this.command((redis) => redis.set(fullKey, json));
      return;
    }
    await this.command((redis) =>
      redis.set(fullKey, json, 'EX', Math.max(1, Math.floor(ttlSeconds))),
    );
  }

  async take<T>(key: string): Promise<T | undefined> {
    const raw = await this.command((redis) =>
      redis.eval(TAKE_IF_PRESENT, 1, `${KEY_PREFIX}${key}`),
    );
    if (typeof raw !== 'string' || raw.length === 0) return undefined;
    return JSON.parse(raw) as T;
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}

/**
 * Valkey with a bounded in-memory fallback for local runs or a Valkey outage. A command that
 * throws (connection refused, timeout) retries against the memory store. A value written to one
 * backend and looked up after a failure in the other is simply not found: the flow asks the user
 * to sign in again, and a one-time code can never be redeemed twice across the two stores.
 */
@Injectable()
export class FallbackMcpStateStore extends McpStateStore implements OnApplicationShutdown {
  constructor(
    private readonly primary: McpStateStore,
    private readonly fallback: McpStateStore,
  ) {
    super();
  }

  async get<T>(key: string): Promise<T | undefined> {
    try {
      return await this.primary.get<T>(key);
    } catch {
      return this.fallback.get<T>(key);
    }
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    try {
      await this.primary.set(key, value, ttlSeconds);
    } catch {
      await this.fallback.set(key, value, ttlSeconds);
    }
  }

  async take<T>(key: string): Promise<T | undefined> {
    try {
      return await this.primary.take<T>(key);
    } catch {
      return this.fallback.take<T>(key);
    }
  }

  onApplicationShutdown(): void {
    const primary = this.primary as { onApplicationShutdown?: () => void };
    primary.onApplicationShutdown?.();
  }
}
