// ClamdClient against the fake clamd (same wire protocol as the real one).
// EICAR comes from fake-clamd.ts's helper and stays in memory.
import { createServer, type AddressInfo, type Server } from 'node:net';
import { Readable } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import { ClamdClient } from './clamd.client';
import {
  FAKE_CLAMD_SIGNATURE,
  FAKE_CLAMD_VERSION,
  eicarBytes,
  startFakeClamd,
  type FakeClamd,
} from './fake-clamd';

let fake: FakeClamd | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

async function client(mode?: 'ok' | 'hang' | 'error', timeoutMs = 2_000) {
  fake = await startFakeClamd(mode === undefined ? {} : { mode });
  return new ClamdClient({ host: fake.host, port: fake.port, timeoutMs });
}

describe('ClamdClient', () => {
  it('ping and version', async () => {
    const c = await client();
    expect(await c.ping()).toBe(true);
    expect(await c.version()).toBe(FAKE_CLAMD_VERSION);
  });

  it('says clean for ordinary bytes', async () => {
    const c = await client();
    const result = await c.scan(Readable.from([Buffer.from('just a harmless file')]));
    expect(result).toMatchObject({ verdict: 'clean' });
    expect(fake?.scans[0]?.bytes).toBe(20);
  });

  it('says infected, with the signature, for the EICAR bytes', async () => {
    const c = await client();
    const result = await c.scan(Readable.from([eicarBytes()]));
    expect(result).toMatchObject({ verdict: 'infected', signature: FAKE_CLAMD_SIGNATURE });
  });

  it('still finds EICAR when it is split across chunks', async () => {
    const c = await client();
    const eicar = eicarBytes();
    const cut = 31; // inside the string
    const result = await c.scan(
      Readable.from([
        Buffer.from('prefix-'),
        eicar.subarray(0, cut),
        eicar.subarray(cut),
        Buffer.from('-suffix'),
      ]),
    );
    expect(result).toMatchObject({ verdict: 'infected', signature: FAKE_CLAMD_SIGNATURE });
    // Proof that the split really reached clamd as separate chunks (it is not the client gluing them back).
    expect(fake?.scans[0]?.chunkSizes.length).toBeGreaterThanOrEqual(4);
    expect(fake?.scans[0]?.chunkSizes).toContain(cut);
  });

  it('streams a file bigger than one chunk in order', async () => {
    const c = await client();
    const big = Buffer.alloc(5 * 1024 * 1024, 7);
    const result = await c.scan(Readable.from([big]));
    expect(result.verdict).toBe('clean');
    expect(fake?.scans[0]?.bytes).toBe(big.length);
    expect(Math.max(...(fake?.scans[0]?.chunkSizes ?? []))).toBeLessThanOrEqual(64 * 1024);
  });

  it('turns a hung scanner into an error verdict within the timeout', async () => {
    const c = await client('hang', 300);
    const started = Date.now();
    const result = await c.scan(Readable.from([Buffer.from('x')]));
    expect(result.verdict).toBe('error');
    expect(result.detail).toMatch(/did not answer in time/);
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('turns a clamd ERROR line into an error verdict (never clean)', async () => {
    const c = await client('error');
    const result = await c.scan(Readable.from([Buffer.from('x')]));
    expect(result.verdict).toBe('error');
    expect(result.detail).toContain('ERROR');
  });

  it('reports the size-limit reply as an error verdict', async () => {
    fake = await startFakeClamd({ streamMaxBytes: 1024 });
    const c = new ClamdClient({ host: fake.host, port: fake.port, timeoutMs: 2_000 });
    const result = await c.scan(Readable.from([Buffer.alloc(200 * 1024)]));
    expect(result.verdict).toBe('error');
    expect(result.detail).toMatch(/size limit/);
  });

  it('turns a refused connection into an error verdict, and ping into false', async () => {
    const dead = await startFakeClamd();
    const { port } = dead;
    await dead.close(); // nobody listens on this port any more
    const c = new ClamdClient({ host: '127.0.0.1', port, timeoutMs: 500 });
    expect((await c.scan(Readable.from([Buffer.from('x')]))).verdict).toBe('error');
    expect(await c.ping()).toBe(false);
  });

  it('turns a source stream that fails into an error verdict', async () => {
    const c = await client();
    async function* broken(): AsyncGenerator<Buffer> {
      yield Buffer.from('start');
      await Promise.resolve();
      throw new Error('disk read failed');
    }
    const result = await c.scan(Readable.from(broken()));
    expect(result.verdict).toBe('error');
    expect(result.detail).toBe('disk read failed');
  });

  // R7: only an infrastructure failure may be retried; a clamd answer is final.
  it('marks a refused connection, a timeout and a failing source as transient (retry later)', async () => {
    const dead = await startFakeClamd();
    const { port } = dead;
    await dead.close();
    const refused = new ClamdClient({ host: '127.0.0.1', port, timeoutMs: 500 });
    expect(await refused.scan(Readable.from([Buffer.from('x')]))).toMatchObject({
      verdict: 'error',
      transient: true,
    });

    const hung = await client('hang', 300);
    expect(await hung.scan(Readable.from([Buffer.from('x')]))).toMatchObject({
      verdict: 'error',
      transient: true,
    });

    const c = await client();
    async function* broken(): AsyncGenerator<Buffer> {
      yield Buffer.from('start');
      await Promise.resolve();
      throw new Error('disk read failed');
    }
    expect(await c.scan(Readable.from(broken()))).toMatchObject({
      verdict: 'error',
      transient: true,
    });
  });

  it('marks an empty reply (clamd died mid-scan) as transient', async () => {
    const silent = await replyServer(null);
    const result = await new ClamdClient({
      host: '127.0.0.1',
      port: silent.port,
      timeoutMs: 1_000,
    }).scan(Readable.from([Buffer.from('x')]));
    expect(result).toMatchObject({ verdict: 'error', transient: true });
  });

  it('does not mark a clamd ERROR line or the size-limit reply as transient (a definite answer)', async () => {
    const c = await client('error');
    const lookup = await c.scan(Readable.from([Buffer.from('x')]));
    expect(lookup.verdict).toBe('error');
    expect(lookup.transient).not.toBe(true);

    fake = await startFakeClamd({ streamMaxBytes: 1024 });
    const big = new ClamdClient({ host: fake.host, port: fake.port, timeoutMs: 2_000 });
    const tooBig = await big.scan(Readable.from([Buffer.alloc(200 * 1024)]));
    expect(tooBig.verdict).toBe('error');
    expect(tooBig.transient).not.toBe(true);
  });

  // R20: with AlertExceedsMax yes (infra/clamav/clamd.conf) clamd reports an archive over its scan limits as a
  // FOUND with a Heuristics.Limits.Exceeded signature. That has to block the file, not count as an error.
  it.each([
    'Heuristics.Limits.Exceeded',
    'Heuristics.Limits.Exceeded.MaxFileSize',
    'Heuristics.Limits.Exceeded.MaxRecursion',
  ])('says infected for a file that exceeds the scan limits (%s)', async (signature) => {
    const server = await replyServer(`stream: ${signature} FOUND`);
    const result = await new ClamdClient({
      host: '127.0.0.1',
      port: server.port,
      timeoutMs: 1_000,
    }).scan(Readable.from([Buffer.from('a deeply nested archive')]));
    expect(result).toMatchObject({ verdict: 'infected', signature });
  });
});

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

/** A one-trick clamd: reads INSTREAM until the zero-length chunk, then sends `reply` (or just hangs up). */
async function replyServer(reply: string | null): Promise<{ port: number }> {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    let seen = Buffer.alloc(0);
    socket.on('data', (data: Buffer) => {
      seen = Buffer.concat([seen, data]);
      // The stream ends with four zero bytes (a zero-length chunk).
      if (seen.subarray(-4).equals(Buffer.alloc(4))) {
        socket.end(reply === null ? '' : `${reply}\0`);
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port };
}

// ------------------------------------------------------------------- on demand (X-C11)

/** A port nobody listens on: bound once by the OS, then released. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Counts the connections it accepts and closes each at once, as the supervisor's wake port does. */
async function wakeListener(): Promise<{ port: number; connections: () => number }> {
  let count = 0;
  const server = createServer((socket) => {
    count += 1;
    socket.on('error', () => undefined);
    socket.end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, connections: () => count };
}

/** Just clamd's PING on a given port, standing in for a clamd that finished loading its signatures. */
async function pongServerOn(port: number): Promise<void> {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.on('data', (data: Buffer) => {
      if (data.includes(0)) socket.end('PONG\0');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
}

/** A clamd still loading: it accepts PING and answers PONG only after `delayMs`. */
async function slowPongServer(delayMs: number): Promise<{ port: number }> {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.on('data', (data: Buffer) => {
      if (data.includes(0)) setTimeout(() => socket.end('PONG '), delayMs);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port };
}

describe('ClamdClient on demand', () => {
  it('wake connects to the wake port; false when nothing listens', async () => {
    const listener = await wakeListener();
    const c = new ClamdClient({ host: '127.0.0.1', port: 1, wakePort: listener.port });
    expect(await c.wake()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(listener.connections()).toBe(1);

    const closed = await freePort();
    const started = Date.now();
    expect(await new ClamdClient({ host: '127.0.0.1', port: 1, wakePort: closed }).wake()).toBe(
      false,
    );
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('waitUntilReady waits for clamd to start, and gives up after startWaitMs', async () => {
    const p = await freePort();
    const wakePort = await freePort();
    // clamd "finishes loading" 1.5 s from now.
    const late = setTimeout(() => void pongServerOn(p), 1_500);
    try {
      const started = Date.now();
      const ready = await new ClamdClient({
        host: '127.0.0.1',
        port: p,
        wakePort,
        timeoutMs: 200,
        startWaitMs: 5_000,
      }).waitUntilReady(200);
      expect(ready).toBe(true);
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_400);
    } finally {
      clearTimeout(late);
    }

    const closed = await freePort();
    const started = Date.now();
    const ready = await new ClamdClient({
      host: '127.0.0.1',
      port: closed,
      wakePort: closed,
      timeoutMs: 200,
      startWaitMs: 600,
    }).waitUntilReady(200);
    const waited = Date.now() - started;
    expect(ready).toBe(false);
    expect(waited).toBeGreaterThanOrEqual(600);
    expect(waited).toBeLessThanOrEqual(1_500);
  });

  // Review of PR 262: the start wait is a deadline, not a minimum. A PING still waiting does not run past it.
  it('waitUntilReady gives up at startWaitMs even while a PING is still waiting for its answer', async () => {
    const slow = await slowPongServer(600);
    const started = Date.now();
    const ready = await new ClamdClient({
      host: '127.0.0.1',
      port: slow.port,
      wakePort: await freePort(),
      timeoutMs: 5_000,
      startWaitMs: 150,
    }).waitUntilReady(50);
    expect(ready).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
