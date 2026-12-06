// One https POST to an address the outbound URL guard already checked. The socket connects to that address and
// presents the host name for TLS (SNI and certificate check) and as Host, so no second name lookup can change the
// target between the check and the call (DNS rebinding). One deadline for the whole call, and a cap on the bytes kept.
import { request } from 'node:https';

export const OUTBOUND_TIMEOUT_MS = 10_000;
export const OUTBOUND_ANSWER_MAX_BYTES = 2048;

export interface PinnedTarget {
  hostname: string;
  address: string;
}

export interface PinnedAnswer {
  status: number;
  /** At most OUTBOUND_ANSWER_MAX_BYTES of the answer body, as UTF-8 text. */
  bodyText: string;
}

/**
 * The call failed or ran out of time. The message is one of two fixed texts: a Node error message can carry the
 * address, and the caller may log this one.
 */
export class OutboundCallError extends Error {}

/** One https POST of a JSON body to `target.address`, presenting `target.hostname` for TLS and as Host. */
export function postJsonPinned(
  target: PinnedTarget,
  url: URL,
  body: string,
  timeoutMs: number = OUTBOUND_TIMEOUT_MS,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<PinnedAnswer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      reject(error);
    };
    // No `lookup` option: `host` is already an address.
    const req = request(
      {
        host: target.address,
        servername: target.hostname,
        port: url.port === '' ? 443 : Number(url.port),
        path: url.pathname + url.search,
        method: 'POST',
        // The extra headers go first, so they can never replace the three fixed ones.
        headers: {
          ...extraHeaders,
          host: url.host,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let kept = 0;
        res.on('data', (chunk: Buffer) => {
          // Keep the first bytes for the log; read the rest to the end so the socket closes cleanly.
          if (kept >= OUTBOUND_ANSWER_MAX_BYTES) return;
          const part = chunk.subarray(0, OUTBOUND_ANSWER_MAX_BYTES - kept);
          chunks.push(part);
          kept += part.length;
        });
        res.on('error', () => fail(new OutboundCallError('outbound call failed')));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            status: res.statusCode ?? 0,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    const timer = setTimeout(
      () => fail(new OutboundCallError('outbound call timed out')),
      timeoutMs,
    );
    req.on('error', () => fail(new OutboundCallError('outbound call failed')));
    req.end(body);
  });
}
