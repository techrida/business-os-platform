import 'server-only';

import { VALKEY_INSTANCE_KEY } from '@bos/contracts';

import { getEnv, isLocalhostUrl } from './env';
import { getRedis } from './session';
import { compareValkeyInstance, watchValkeyInstance } from './valkey-instance';

/** Starts the check in the background (see valkey-instance.ts); the server keeps starting meanwhile. */
export function startValkeyInstanceWatch(): void {
  let env: ReturnType<typeof getEnv>;
  try {
    env = getEnv();
  } catch {
    return; // A broken env fails the first request with its own message; nothing to compare yet.
  }
  void watchValkeyInstance({
    compare: () =>
      compareValkeyInstance({
        readOwn: () => getRedis().get(VALKEY_INSTANCE_KEY),
        fetchApi: () =>
          fetch(new URL('/health/ready', env.API_INTERNAL_URL), {
            cache: 'no-store',
            signal: AbortSignal.timeout(5_000),
          }),
      }),
    production: !isLocalhostUrl(env.WORKSPACE_PUBLIC_URL),
    exit: (code) => process.exit(code),
    log: (level, line) => (level === 'error' ? console.error(line) : console.warn(line)),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}
