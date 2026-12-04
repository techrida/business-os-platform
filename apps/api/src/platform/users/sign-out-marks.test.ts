import { createServer, type Server } from 'node:net';

import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CoreConfig } from '../config/config';
import { ValkeySignOutMarks } from './sign-out-marks';

/** A port nothing listens on: bound once, then closed again. */
async function closedPort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('ValkeySignOutMarks when Valkey is unreachable (PROD-U40 F5)', () => {
  let marks: ValkeySignOutMarks | undefined;

  afterEach(() => {
    marks?.onApplicationShutdown();
    vi.restoreAllMocks();
  });

  it('logs the error code only, never the address or the unhandled-error dump, and the sign-out rejects', async () => {
    const port = await closedPort();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    marks = new ValkeySignOutMarks({
      VALKEY_URL: `redis://:not-a-real-password@127.0.0.1:${port}`,
    } as CoreConfig);

    await expect(marks.signOutEverywhere('zitadel-user-1')).rejects.toBeInstanceOf(Error);

    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes('ECONNREFUSED'))).toBe(true);
    for (const line of lines) {
      expect(line).not.toContain(String(port));
      expect(line).not.toContain('127.0.0.1');
      expect(line).not.toContain('not-a-real-password');
    }
    // ioredis prints "[ioredis] Unhandled error event" with the whole error when no listener is attached.
    expect(consoleError.mock.calls.map((c) => String(c[0]))).not.toContainEqual(
      expect.stringContaining('Unhandled error event'),
    );
  });
});
