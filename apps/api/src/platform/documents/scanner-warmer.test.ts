// ScannerWarmer against a real TCP listener standing in for the clamav container's wake port.
import { createServer, type AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { ScannerWarmer } from './scanner-warmer';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function wakePort(): Promise<{ port: number; connections: () => number }> {
  let count = 0;
  const server = createServer((socket) => {
    count += 1;
    socket.on('error', () => undefined);
    socket.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port, connections: () => count };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('ScannerWarmer', () => {
  it('warms once per 30 s, never when there is no scanner', async () => {
    const listener = await wakePort();
    const clock = [0, 10_000, 31_000];
    let at = 0;
    const warmer = new ScannerWarmer(
      { host: '127.0.0.1', port: listener.port },
      () => clock[at] ?? 0,
    );
    for (at = 0; at < clock.length; at += 1) {
      warmer.warm();
      await pause(100);
    }
    expect(listener.connections()).toBe(2);

    expect(() => new ScannerWarmer(null).warm()).not.toThrow();
  });
});
