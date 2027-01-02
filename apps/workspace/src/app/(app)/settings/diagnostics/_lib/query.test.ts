import { describe, expect, it } from 'vitest';

import {
  EMPTY_PRIVATE_FILTERS,
  defaultFilters,
  diagnosticsHref,
  formatSkew,
  fromKathmanduLocal,
  privateFilterError,
  readSafeFilters,
  toKathmanduLocal,
  toSearchQuery,
} from './query';

const NOW = 1_800_000_000_000;
const ACTOR = '33333333-3333-4333-8333-333333333333';

describe('diagnostics safe URL filters', () => {
  it('defaults to the last hour of failures', () => {
    expect(readSafeFilters({}, NOW)).toEqual({
      fromMs: NOW - 3_600_000,
      toMs: NOW,
      result: 'failure',
    });
  });

  it('accepts only safe facets and clamps the window to 24 hours', () => {
    const filters = readSafeFilters(
      {
        from: String(NOW - 48 * 3_600_000),
        to: String(NOW),
        surface: 'portal',
        result: 'all',
        kind: 'request',
        route: 'portal.invoices',
        release: 'v0.8.11',
        actorId: ACTOR,
        traceId: 'trace-secret',
      },
      NOW,
    );
    expect(filters).toEqual({
      fromMs: NOW - 24 * 3_600_000,
      toMs: NOW,
      surface: 'portal',
      kind: 'request',
      route: 'portal.invoices',
      release: 'v0.8.11',
    });
  });

  it('never serializes sensitive exact identifiers into the URL', () => {
    const filters = defaultFilters(NOW);
    const query = toSearchQuery(filters, {
      ...EMPTY_PRIVATE_FILTERS,
      actorId: ACTOR,
      requestId: 'req-12345678',
    });
    const href = diagnosticsHref(filters);
    expect(href).not.toContain(ACTOR);
    expect(href).not.toContain('req-12345678');
    expect(query.actorId).toBe(ACTOR);
    expect(query.requestId).toBe('req-12345678');
  });

  it('rejects malformed exact references before sending them', () => {
    expect(privateFilterError({ ...EMPTY_PRIVATE_FILTERS, actorId: 'not-a-uuid' })).toMatch(
      /Actor must be a full UUID/,
    );
    expect(privateFilterError({ ...EMPTY_PRIVATE_FILTERS, traceId: 'bad code' })).toMatch(
      /Trace must be a full bounded code/,
    );
    expect(privateFilterError({ ...EMPTY_PRIVATE_FILTERS, actorId: ACTOR })).toBeNull();
  });

  it('converts Nepal wall time and computes clock skew without guessing', () => {
    expect(toKathmanduLocal(Date.parse('2027-01-02T10:00:00Z'))).toBe('2027-01-02T15:45');
    expect(fromKathmanduLocal('2027-01-02T15:45')).toBe(Date.parse('2027-01-02T10:00:00Z'));
    expect(formatSkew('2027-01-02T10:00:01.500Z', '2027-01-02T10:00:00.000Z')).toContain('+1500 ms');
  });
});
