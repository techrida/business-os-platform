import { describe, expect, it, vi } from 'vitest';

import {
  ERROR_BURST_COOLDOWN_MS,
  ERROR_RATE_WINDOW_MS,
  ServerErrorWatch,
} from './server-errors';

describe('ServerErrorWatch', () => {
  it('five errors in five minutes are not a burst, the sixth is', () => {
    const watch = new ServerErrorWatch();
    const onBurst = vi.fn();
    watch.onBurst(onBurst);

    for (let i = 0; i < 5; i += 1) watch.record('/v1/a', `corr-000${i + 1}`, 1_000 + i);
    expect(onBurst).not.toHaveBeenCalled();

    watch.record('/v1/b', 'corr-0006', 6_000);
    expect(onBurst).toHaveBeenCalledExactlyOnceWith({
      count: 6,
      route: '/v1/b',
      correlationId: 'corr-0006',
      atMs: 6_000,
    });
  });

  it('errors older than five minutes fall out of the window', () => {
    const watch = new ServerErrorWatch();
    const onBurst = vi.fn();
    watch.onBurst(onBurst);

    for (let i = 0; i < 5; i += 1) watch.record('/v1/a', 'corr-0001', i);
    watch.record('/v1/a', 'corr-0006', ERROR_RATE_WINDOW_MS + 10);

    expect(onBurst).not.toHaveBeenCalled();
  });

  it('hands out one burst per cooldown, then another', () => {
    const watch = new ServerErrorWatch();
    const onBurst = vi.fn();
    watch.onBurst(onBurst);

    for (let i = 1; i <= 6; i += 1) watch.record('/v1/a', 'corr-0001', i);
    watch.record('/v1/a', 'corr-0007', 7);
    expect(onBurst).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 6; i += 1) {
      watch.record('/v1/a', 'corr-0008', ERROR_BURST_COOLDOWN_MS + 10 + i);
    }
    expect(onBurst).toHaveBeenCalledTimes(2);
  });

  it('retryAfter lets the next error hand out a burst after the delay', () => {
    const watch = new ServerErrorWatch();
    const onBurst = vi.fn();
    watch.onBurst(onBurst);

    for (let i = 1; i <= 6; i += 1) watch.record('/v1/a', 'corr-0001', i);
    watch.retryAfter(60_000, 6);
    watch.record('/v1/a', 'corr-0007', 60_005);
    expect(onBurst).toHaveBeenCalledTimes(1);

    watch.record('/v1/a', 'corr-0008', 60_006);
    expect(onBurst).toHaveBeenCalledTimes(2);
  });

  it('a throwing listener does not stop the next listener or the caller', () => {
    const watch = new ServerErrorWatch();
    const nextListener = vi.fn();
    watch.onBurst(() => {
      throw new Error('x');
    });
    watch.onBurst(nextListener);

    expect(() => {
      for (let i = 1; i <= 6; i += 1) watch.record('/v1/a', 'corr-0001', i);
    }).not.toThrow();
    expect(nextListener).toHaveBeenCalledTimes(1);
  });
});
