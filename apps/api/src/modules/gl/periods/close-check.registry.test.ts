import { PERIOD_CLOSE_ITEM_KEYS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { CloseCheckRegistry } from './close-check.registry';

describe('CloseCheckRegistry', () => {
  it('keeps every required key visible and treats a missing implementation as not done', async () => {
    const registry = new CloseCheckRegistry();
    registry.register({
      key: 'unposted_events',
      run: () => Promise.resolve({ ok: true, blockers: 0, detail: 'Done' }),
    });
    const results = await registry.runAll(
      {} as never,
      { tenantId: 't', organizationId: 'o' },
      {
        id: 'p',
        startDate: '2026-07-17',
        endDate: '2026-08-16',
      },
    );
    expect(results.map(({ key }) => key)).toEqual(PERIOD_CLOSE_ITEM_KEYS);
    expect(results[0]).toMatchObject({
      key: 'unposted_events',
      registered: true,
      result: { ok: true },
    });
    expect(results[1]).toMatchObject({
      key: 'posting_exceptions',
      registered: false,
      result: { ok: false, blockers: 0, detail: 'No check installed' },
    });
  });

  it('refuses a second implementation for the same key', () => {
    const registry = new CloseCheckRegistry();
    const check = {
      key: 'unposted_events' as const,
      run: () => Promise.resolve({ ok: true, blockers: 0, detail: 'Done' }),
    };
    registry.register(check);
    expect(() => registry.register(check)).toThrow(
      'close check "unposted_events" is already registered',
    );
  });
});
