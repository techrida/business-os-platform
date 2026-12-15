import { describe, expect, it } from 'vitest';

import { afterLease, withAfterLease } from './after-lease';

function queuedStep(step: () => void): () => Promise<void> {
  return () => Promise.resolve().then(step);
}

describe('afterLease', () => {
  it('runs a queued step after the wrapped work, not during it', async () => {
    const order: string[] = [];
    await withAfterLease(async () => {
      await afterLease(
        queuedStep(() => {
          order.push('step');
        }),
      );
      order.push('work end');
    });
    expect(order).toEqual(['work end', 'step']);
  });

  it('runs queued steps even when the wrapped work throws, then rethrows', async () => {
    const order: string[] = [];
    await expect(
      withAfterLease(async () => {
        await afterLease(
          queuedStep(() => {
            order.push('step');
          }),
        );
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(order).toEqual(['step']);
  });

  it('runs a step at once outside a wrapper and defers nested work to the outer wrapper', async () => {
    const order: string[] = [];
    await afterLease(
      queuedStep(() => {
        order.push('immediate');
      }),
    );
    expect(order).toEqual(['immediate']);
    order.length = 0;

    await withAfterLease(async () => {
      await withAfterLease(async () => {
        await afterLease(
          queuedStep(() => {
            order.push('step');
          }),
        );
        order.push('inner end');
      });
      expect(order).toEqual(['inner end']);
      order.push('outer end');
    });
    expect(order).toEqual(['inner end', 'outer end', 'step']);
  });

  it('continues to the next queued step when a step throws', async () => {
    const order: string[] = [];
    await expect(
      withAfterLease(async () => {
        await afterLease(
          queuedStep(() => {
            order.push('first');
            throw new Error('step failed');
          }),
        );
        await afterLease(
          queuedStep(() => {
            order.push('second');
          }),
        );
        return 'done';
      }),
    ).resolves.toBe('done');
    expect(order).toEqual(['first', 'second']);
  });
});
