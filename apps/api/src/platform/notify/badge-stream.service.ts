// Live badge (X-C17): one LISTEN connection per API process fans committed badge changes out to the open streams
// of NotifyController.stream. Its own LISTEN-only client (R-88), not a pool client, so it never takes a pool slot.
import { createListenClient, type ListenClient } from '@bos/db';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';

import { CoreConfig } from '../config/config';
import { BADGE_CHANNEL, badgeKey } from './badge-channel';

@Injectable()
export class BadgeStreamService implements OnModuleDestroy {
  private readonly listeners = new Map<string, Set<() => void>>();
  private client: ListenClient | null = null;
  private connecting: Promise<void> | null = null;
  private retry: NodeJS.Timeout | null = null;
  private closed = false;
  private readonly log = new Logger(BadgeStreamService.name);

  constructor(private readonly config: CoreConfig) {}

  /** Calls `onChange` each time the person's counts may have changed; returns the function that stops it. */
  subscribe(tenantId: string, userId: string, onChange: () => void): () => void {
    const key = badgeKey(tenantId, userId);
    let set = this.listeners.get(key);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(onChange);
    void this.ensureListening();
    return () => {
      const current = this.listeners.get(key);
      if (current === undefined) return;
      current.delete(onChange);
      // The connection stays open when the last stream goes: the next tab reuses it.
      if (current.size === 0) this.listeners.delete(key);
    };
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    if (this.retry !== null) clearTimeout(this.retry);
    this.retry = null;
    this.listeners.clear();
    await this.client?.end().catch(() => undefined);
    this.client = null;
  }

  private ensureListening(): Promise<void> {
    if (this.closed || this.client !== null) return Promise.resolve();
    if (this.connecting !== null) return this.connecting;
    this.connecting = (async () => {
      let c: ListenClient | null = null;
      try {
        c = createListenClient(this.config.DATABASE_URL);
        c.on('notification', (msg) => this.deliver(msg.payload));
        const opened = c;
        c.on('error', (err) => this.drop(opened, err.message));
        c.on('end', () => this.drop(opened, 'connection ended'));
        await c.connect();
        await c.listen(BADGE_CHANNEL);
        // The module shut down while this connected: close it, or the open socket keeps the process alive.
        if (this.closed) {
          await c.end().catch(() => undefined);
          return;
        }
        this.client = c;
        // An event may have been missed while there was no connection.
        for (const set of this.listeners.values()) callEach(set);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // The message only: the URL carries a password.
        this.log.warn(`badge listener could not connect: ${message}`);
        // A client that connected but could not LISTEN is closed, never left open.
        void c?.end().catch(() => undefined);
        this.scheduleRetry();
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  private drop(c: ListenClient, why: string): void {
    if (this.client !== c) return;
    this.client = null;
    this.log.warn(`badge listener lost: ${why}`);
    void c.end().catch(() => undefined);
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.closed || this.retry !== null) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (this.listeners.size > 0) void this.ensureListening();
    }, 5_000);
    this.retry.unref();
  }

  private deliver(payload: string | undefined): void {
    if (payload === undefined) return;
    const set = this.listeners.get(payload);
    if (set !== undefined) callEach(set);
  }
}

function callEach(set: Set<() => void>): void {
  for (const fn of set) {
    try {
      fn();
    } catch {
      // One broken stream never stops the others.
    }
  }
}
