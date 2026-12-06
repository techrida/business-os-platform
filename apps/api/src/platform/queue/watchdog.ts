// Event loop watchdog (P7 X-C21): a helper thread that ends the process when the main thread's event loop has not
// turned for 30 s, so Docker (restart: unless-stopped) starts a fresh one. A timer on the main thread cannot do
// this: it never fires while the loop is blocked.
import { Worker } from 'node:worker_threads';

import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';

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

/**
 * The helper thread's code: plain CommonJS, because `eval: true` runs it as a script (TypeScript does not check it;
 * the watchdog tests do). It writes with writeSync to fd 2: its console output would go through the blocked main
 * thread and never appear. process.kill with the process's own id ends the whole process, not only the thread.
 */
const WATCHDOG_THREAD_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { writeSync } = require('node:fs');
const beats = new Int32Array(workerData.buffer);
let last = Atomics.load(beats, 0);
let misses = 0;
setInterval(() => {
  const now = Atomics.load(beats, 0);
  if (now === last) {
    misses += 1;
  } else {
    misses = 0;
    last = now;
  }
  if (misses >= workerData.strikes) {
    if (workerData.onStuck === 'message') {
      parentPort.postMessage('stuck');
      misses = 0;
    } else {
      writeSync(2, 'event loop watchdog: no beat for ' + misses * workerData.checkMs + ' ms, ending the process\\n');
      process.kill(process.pid, 'SIGKILL');
    }
  }
}, workerData.checkMs);
`;

export function startWatchdog(options: WatchdogOptions): RunningWatchdog {
  const buffer = new SharedArrayBuffer(4);
  const beats = new Int32Array(buffer);
  const beat = setInterval(() => Atomics.add(beats, 0, 1), options.beatMs);
  beat.unref();
  const thread = new Worker(WATCHDOG_THREAD_SOURCE, {
    eval: true,
    workerData: {
      buffer,
      checkMs: options.checkMs,
      strikes: options.strikes,
      onStuck: options.onStuck,
    },
  });
  thread.unref();
  return {
    thread,
    async stop() {
      clearInterval(beat);
      await thread.terminate();
    },
  };
}

/** Starts the watchdog in production only: tests and dev never run a helper thread. */
@Injectable()
export class EventLoopWatchdog implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(EventLoopWatchdog.name);
  private running: RunningWatchdog | undefined;

  constructor(private readonly config: CoreConfig) {}

  onApplicationBootstrap(): void {
    if (this.config.NODE_ENV !== 'production') return;
    this.running = startWatchdog(WATCHDOG_DEFAULTS);
    this.logger.log('event loop watchdog on: 30 s without a beat ends the process');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.running?.stop();
  }
}
