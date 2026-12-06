// The Postal replay guard (unit X-S06, notifications-email#2). Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/notify/postal-replay.guard.test.ts
import { describe, expect, it } from 'vitest';

import type { CoreConfig } from '../config/config';
import { postalReplayKey, ValkeyPostalReplayGuard } from './postal-replay.guard';

describe('PostalReplayGuard', () => {
  it('B3 the key is the sha256 of the body and Valkey being away lets the bounce through', async () => {
    expect(postalReplayKey(Buffer.from('a'))).toBe(
      'postal-hook:ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb',
    );
    const guard = new ValkeyPostalReplayGuard({
      VALKEY_URL: 'redis://127.0.0.1:1',
    } as unknown as CoreConfig);
    try {
      const started = Date.now();
      await expect(guard.claim(Buffer.from('a'))).resolves.toMatchObject({ kind: 'first' });
      await expect(guard.remember(Buffer.from('a'))).resolves.toBeUndefined();
      expect(Date.now() - started).toBeLessThan(5_000);
      await expect(guard.forget(Buffer.from('a'), 'token')).resolves.toBeUndefined();
    } finally {
      guard.onApplicationShutdown();
    }
  }, 10_000);
});
