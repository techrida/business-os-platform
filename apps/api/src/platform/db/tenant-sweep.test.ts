import { describe, expect, it } from 'vitest';

import { assertSweepSucceeded } from './tenant-sweep';

describe('assertSweepSucceeded', () => {
  it('A1 assertSweepSucceeded returns when no tenant failed', () => {
    expect(() =>
      assertSweepSucceeded('outbox.drain', { tenants: 2, failed: [], missing: [] }),
    ).not.toThrow();
  });

  it('A3 assertSweepSucceeded ignores tenants with no default entity: only the seal fails on them', () => {
    expect(() =>
      assertSweepSucceeded('outbox.drain', { tenants: 2, failed: [], missing: ['c'] }),
    ).not.toThrow();
  });

  it('A2 assertSweepSucceeded names every failed tenant', () => {
    expect(() =>
      assertSweepSucceeded('outbox.drain', {
        tenants: 3,
        missing: [],
        failed: [
          { tenantId: 'a', message: 'boom' },
          { tenantId: 'b', message: 'bang' },
        ],
      }),
    ).toThrow(new Error('outbox.drain: 2 of 3 tenant(s) failed: a: boom; b: bang'));
  });
});
