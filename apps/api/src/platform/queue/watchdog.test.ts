import { describe, expect, it } from 'vitest';

import type { CoreConfig } from '../config/config';
import { EventLoopWatchdog, type RunningWatchdog, startWatchdog } from './watchdog';

// Only 'message' mode here: a kill-mode helper would end the test runner during the busy-wait (W4 starts one in
// production mode and stops it before any blocking code runs).
const TEST_OPTIONS = { beatMs: 10, checkMs: 100, strikes: 3, onStuck: 'message' } as const;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function messages(watchdog: RunningWatchdog): unknown[] {
  const seen: unknown[] = [];
  watchdog.thread.on('message', (message) => seen.push(message));
  return seen;
}

describe('startWatchdog', () => {
  it('reports a stuck event loop', async () => {
    const watchdog = startWatchdog(TEST_OPTIONS);
    const seen = messages(watchdog);
    try {
      await sleep(200);
      const end = Date.now() + 800;
      while (Date.now() < end) {
        // Blocks the event loop: no beat, while the helper thread keeps looking.
      }
      for (let waited = 0; waited < 1_000 && !seen.includes('stuck'); waited += 50) await sleep(50);
      expect(seen).toContain('stuck');
    } finally {
      await watchdog.stop();
    }
  });

  it('stays quiet while the event loop turns', async () => {
    const watchdog = startWatchdog(TEST_OPTIONS);
    const seen = messages(watchdog);
    try {
      await sleep(800);
      expect(seen).toEqual([]);
    } finally {
      await watchdog.stop();
    }
  });

  it('stop ends the helper thread', async () => {
    const watchdog = startWatchdog(TEST_OPTIONS);
    const exited = new Promise<number>((resolve) => watchdog.thread.once('exit', resolve));
    await watchdog.stop();
    await expect(exited).resolves.toBeTypeOf('number');
  });
});

describe('EventLoopWatchdog', () => {
  it('starts only in production', async () => {
    const running = (watchdog: EventLoopWatchdog) =>
      (watchdog as unknown as { running?: RunningWatchdog }).running;

    const inTest = new EventLoopWatchdog({ NODE_ENV: 'test' } as CoreConfig);
    inTest.onApplicationBootstrap();
    expect(running(inTest)).toBeUndefined();
    await inTest.onApplicationShutdown();

    const inProduction = new EventLoopWatchdog({ NODE_ENV: 'production' } as CoreConfig);
    inProduction.onApplicationBootstrap();
    const helper = running(inProduction);
    expect(helper).toBeDefined();
    const exited = new Promise<number>((resolve) => helper!.thread.once('exit', resolve));
    await inProduction.onApplicationShutdown();
    await expect(exited).resolves.toBeTypeOf('number');
  });
});
