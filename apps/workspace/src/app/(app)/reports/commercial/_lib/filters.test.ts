import { describe, expect, it } from 'vitest';

import { parseDashboardParams } from './filters';

const OWNER = '7d0f3c1e-1b2a-4c3d-8e4f-5a6b7c8d9e01';

describe('parseDashboardParams', () => {
  it('keeps a known expiry window and defaults to 30 days', () => {
    expect(parseDashboardParams({ expiringWithin: 'd7' }).expiringWithin).toBe('d7');
    expect(parseDashboardParams({ expiringWithin: ['d14', 'd7'] }).expiringWithin).toBe('d14');
    expect(parseDashboardParams({ expiringWithin: 'd99' }).expiringWithin).toBe('d30');
    expect(parseDashboardParams({}).expiringWithin).toBe('d30');
  });
  it('keeps only well-formed filters', () => {
    expect(
      parseDashboardParams({
        from: '2026-11-01',
        to: 'x',
        owner: OWNER,
        source: 'website',
        currency: 'NPR',
        pipelineBy: 'owner',
        quotationsBy: 'value',
      }),
    ).toEqual({
      filters: { from: '2026-11-01', owner: OWNER, source: 'website', currency: 'NPR' },
      pipelineBy: 'owner',
      quotationsBy: 'value',
      expiringWithin: 'd30',
    });
    expect(
      parseDashboardParams({
        from: 'x',
        owner: 'not-a-guid',
        source: 'tv',
        currency: 'npr',
        pipelineBy: 'zzz',
        quotationsBy: 'zzz',
      }),
    ).toEqual({ filters: {}, pipelineBy: 'stage', quotationsBy: 'status', expiringWithin: 'd30' });
    expect(parseDashboardParams({ from: ['2026-12-01', '2026-11-01'] }).filters).toEqual({
      from: '2026-12-01',
    });
  });
});
