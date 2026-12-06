import type { Redis, RedisOptions } from 'ioredis';

import { errorCategory } from './valkey-health';

/**
 * Fail fast in a Valkey outage (CR-03): a command gets one second and one retry, and with the
 * offline queue off nothing piles up waiting for a connection, so a request fails in about a
 * second instead of hanging. Shared with the OIDC state client.
 */
export const VALKEY_CLIENT_OPTIONS = {
  commandTimeout: 1000,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
} as const satisfies RedisOptions;

/**
 * ioredis emits `error` for every failed connect and reconnect. With no listener it prints the whole
 * error to the console, and the message of an ioredis error can carry the host, the key and the stored
 * record. This listener logs the error name only, so the line is safe and carries the one thing an
 * operator needs: that the client is failing. Shared with the OIDC state client.
 */
export function onClientError(client: Redis, which: 'session' | 'oidc'): void {
  client.on('error', (err: unknown) => {
    console.warn(
      JSON.stringify({
        event: 'valkey.client_error',
        client: which,
        error: err instanceof Error ? err.name : 'unknown',
        category: errorCategory(err),
      }),
    );
  });
}
