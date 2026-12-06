// Event loop watchdog (P7 X-C21): a helper thread that ends the process when the main thread's event loop has not
// turned for 30 s, so Docker (restart: unless-stopped) starts a fresh one. A timer on the main thread cannot do
// this: it never fires while the loop is blocked.
import { Worker } from 'node:worker_threads';

import { Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';

import { CoreConfig } from '../config/config';

export interface WatchdogOptions {
  /** How often the main thread proves it is alive. */
  beatMs: number;
  /** How often the helper thread looks. */
  checkMs: number;
  /** Looks in a row with no new beat before the helper acts. */
  strikes: number;
  /** 'kill': end the process (production). 'message': post 'stuck' to the main thread (tests). */
  onStuck: 'kill' | 'message';
}

/** No beat for 3 looks of 10 s: 30 s without one turn of the event loop. */
export const WATCHDOG_DEFAULTS: WatchdogOptions = {
  beatMs: 1_000,
  checkMs: 10_000,
  strikes: 3,
  onStuck: 'kill',
};

export interface RunningWatchdog {
  readonly thread: Worker;
  stop(): Promise<void>;
}

export function startWatchdog(options: WatchdogOptions): RunningWatchdog {
  void options;
  throw new Error('not implemented');
}

@Injectable()
export class EventLoopWatchdog implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(private readonly config: CoreConfig) {}

  onApplicationBootstrap(): void {
    void this.config;
    throw new Error('not implemented');
  }

  onApplicationShutdown(): Promise<void> {
    throw new Error('not implemented');
  }
}
