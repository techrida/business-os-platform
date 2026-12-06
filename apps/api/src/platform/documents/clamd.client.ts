// A small clamd client over a raw TCP socket (INSTREAM), about 100 lines instead of the unmaintained
// `clamscan` package. Serves NFR Security (every upload is scanned before anyone can download it) and
// Availability (a hung or crashed scanner turns into a verdict, never into a stuck request).
//
// Protocol (clamd man page): a command is "z<NAME>\0". INSTREAM is followed by chunks of
// <uint32 big-endian length><bytes> and ended by a zero-length chunk. clamd answers with one
// NUL-terminated line: "stream: OK", "stream: <Signature> FOUND" or "<message> ERROR".
import { connect, type Socket } from 'node:net';
import type { Readable } from 'node:stream';

/** TCP port of the clamav container's supervisor: any connection to it counts as a warm-up (infra/clamav/on-demand.sh). */
export const SCANNER_WAKE_PORT = 3311;

export interface ClamdOptions {
  host: string;
  port: number;
  /** Silence limit in ms: no byte sent or received for this long ends the call. Default 60 s. */
  timeoutMs?: number;
  /** The supervisor's wake port. Default SCANNER_WAKE_PORT. */
  wakePort?: number;
  /** How long a scan waits for a stopped scanner to start. Default 120 000 ms; 0 = ask once, do not wait. */
  startWaitMs?: number;
}

/** Opens and closes one TCP connection to the wake port. True when it connected within `timeoutMs`. Never throws. */
export function wakeScanner(host: string, port: number, timeoutMs = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.setTimeout(timeoutMs);
    let settled = false;
    const finish = (connected: boolean) => {
      socket.destroy();
      if (settled) return;
      settled = true;
      resolve(connected);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

/** Re-wake this often while waiting, so a long first start (signatures loading) never looks idle. */
const REWAKE_EVERY_MS = 30_000;

export interface ScanResult {
  verdict: 'clean' | 'infected' | 'error';
  signature?: string;
  /** Why the verdict is `error` (a clamd message or a socket error). Never contains file content. */
  detail?: string;
  /**
   * Only with verdict `error`: true when the failure is the infrastructure's (connection refused or reset,
   * timeout, an empty reply because clamd died, a source that could not be read), so a retry later can
   * succeed. Absent means clamd itself answered with an ERROR line (including "size limit exceeded"): a
   * definite answer about this file, which more retries will not change.
   */
  transient?: boolean;
  ms: number;
}

/** Slice size for INSTREAM chunks. clamd has no per-chunk limit, only StreamMaxLength for the total. */
const CHUNK_BYTES = 64 * 1024;
const OK = /^stream: OK$/;
const FOUND = /^stream: (.+) FOUND$/;

/** `work`'s result, or `fallback` once `ms` passed first. The timer never outlives the race. */
function withinMs<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), Math.max(0, ms));
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export class ClamdClient {
  private readonly timeoutMs: number;

  constructor(private readonly options: ClamdOptions) {
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.command('PING')) === 'PONG';
    } catch {
      return false;
    }
  }

  /** Asks the supervisor to start clamd (or keep it running). Never throws. */
  async wake(): Promise<boolean> {
    return wakeScanner(this.options.host, this.options.wakePort ?? SCANNER_WAKE_PORT);
  }

  /**
   * Wakes the scanner and waits until clamd answers PING. `startWaitMs` is a deadline: a PING still waiting for its
   * answer when it passes counts as no answer (0: one PING, no waiting). True when clamd answered in time.
   */
  async waitUntilReady(everyMs = 1_000): Promise<boolean> {
    const maxMs = this.options.startWaitMs ?? 120_000;
    const started = Date.now();
    const left = () => maxMs - (Date.now() - started);
    await this.wake();
    let lastWake = started;
    for (;;) {
      // startWaitMs 0 asks once and does not wait (the tests' dead-scanner clients).
      const answered = maxMs <= 0 ? await this.ping() : await withinMs(this.ping(), left(), false);
      if (answered) return true;
      if (left() <= 0) return false;
      if (Date.now() - lastWake >= REWAKE_EVERY_MS) {
        await this.wake();
        lastWake = Date.now();
      }
      await withinMs(new Promise<void>(() => undefined), Math.min(everyMs, left()), undefined);
    }
  }

  async version(): Promise<string> {
    return this.command('VERSION');
  }

  async scan(src: Readable): Promise<ScanResult> {
    const started = Date.now();
    const ms = () => Date.now() - started;
    try {
      const reply = await this.exchange(async (socket) => {
        await write(socket, Buffer.from('zINSTREAM\0'));
        for await (const piece of src) {
          const chunk = typeof piece === 'string' ? Buffer.from(piece) : (piece as Buffer);
          for (let at = 0; at < chunk.length; at += CHUNK_BYTES) {
            const slice = chunk.subarray(at, at + CHUNK_BYTES);
            const header = Buffer.alloc(4);
            header.writeUInt32BE(slice.length);
            await write(socket, Buffer.concat([header, slice]));
          }
        }
        await write(socket, Buffer.alloc(4)); // zero-length chunk: end of stream
      });
      if (OK.test(reply)) return { verdict: 'clean', ms: ms() };
      // With AlertExceedsMax yes (infra/clamav/clamd.conf) an archive over the scan limits (size, depth, file
      // count) comes back as "stream: Heuristics.Limits.Exceeded[.<limit>] FOUND". It takes this branch, so the
      // file is blocked as `infected`; without that setting clamd would have answered OK for it.
      const found = FOUND.exec(reply);
      if (found?.[1] !== undefined) return { verdict: 'infected', signature: found[1], ms: ms() };
      // Anything else is not a verdict on the file. An empty reply means clamd hung up without answering (it
      // died or restarted mid-scan): the scanner's problem, so transient. An ERROR line is clamd's answer.
      if (reply === '') {
        return { verdict: 'error', detail: 'empty reply from clamd', transient: true, ms: ms() };
      }
      return { verdict: 'error', detail: reply.slice(0, 200), ms: ms() };
    } catch (error) {
      return { verdict: 'error', detail: describe(error), transient: true, ms: ms() };
    }
  }

  private command(name: 'PING' | 'VERSION'): Promise<string> {
    return this.exchange((socket) => write(socket, Buffer.from(`z${name}\0`)));
  }

  /** Opens a connection, runs `send`, returns clamd's one-line reply. Always closes the socket. */
  private async exchange(send: (socket: Socket) => Promise<void>): Promise<string> {
    const socket = await this.open();
    try {
      const reply = readReply(socket);
      reply.catch(() => undefined); // read below; this only stops an early rejection being "unhandled"
      let sendError: unknown;
      try {
        await send(socket);
      } catch (error) {
        sendError = error;
      }
      if (sendError === undefined) return await reply;
      // The send failed. clamd may have answered first (for example "size limit exceeded" and then closed),
      // so give a reply that is already on the way a short moment before reporting the send error.
      const early = await Promise.race([reply.catch(() => ''), delay(300)]);
      if (typeof early === 'string' && early !== '') return early;
      throw sendError instanceof Error ? sendError : new Error(describe(sendError));
    } finally {
      socket.destroy();
    }
  }

  private open(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.options.host, port: this.options.port });
      socket.setTimeout(this.timeoutMs);
      const fail = (error: Error) => {
        socket.destroy();
        reject(error);
      };
      socket.once('error', fail);
      socket.once('timeout', () => fail(new Error('clamd connection timed out')));
      socket.once('connect', () => {
        socket.removeListener('error', fail);
        resolve(socket);
      });
    });
  }
}

function write(socket: Socket, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    // The callback fires when the bytes are flushed, which is also the backpressure for a big file.
    socket.write(data, (error) => (error ? reject(error) : resolve()));
  });
}

/** Resolves with the reply text when clamd sends its NUL terminator or closes. Rejects on silence or a socket error. */
function readReply(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let settled = false;
    const text = () => Buffer.concat(parts).toString('utf8').split('\0')[0]?.trim() ?? '';
    const finish = (action: () => void) => {
      if (!settled) {
        settled = true;
        action();
      }
    };
    socket.on('data', (data: Buffer) => {
      parts.push(data);
      if (data.includes(0)) finish(() => resolve(text()));
    });
    socket.on('end', () => finish(() => resolve(text())));
    socket.on('close', () => finish(() => resolve(text())));
    socket.on('timeout', () => {
      finish(() => reject(new Error('clamd did not answer in time')));
      socket.destroy();
    });
    socket.on('error', (error) =>
      finish(() => (parts.length > 0 ? resolve(text()) : reject(error))),
    );
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
