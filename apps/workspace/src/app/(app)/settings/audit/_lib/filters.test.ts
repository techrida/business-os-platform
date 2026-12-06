import { describe, expect, it } from 'vitest';

import { exportHref, readAuditFilters, toExportRequest, toListFilters } from './filters';

// The audit log's URL (X-S02): filters in Kathmandu days, and the API's opaque cursor (R-39).

describe('audit filters', () => {
  it('reads the filters and drops bad values', () => {
    const all = {
      from: '2026-11-01',
      to: '2026-11-30',
      actorId: 'u1',
      action: 'approvals.approve',
      entityType: 'approval_request',
      entityId: 'r1',
      cursor: 'YTE6OTk',
    };
    expect(readAuditFilters(all)).toEqual(all);
    expect(readAuditFilters({ cursor: 'a+b' })).toEqual({});
    expect(readAuditFilters({ cursor: 'a'.repeat(41) })).toEqual({});
    expect(readAuditFilters({ cursor: ['YTE6OTk', 'x'] })).toEqual({ cursor: 'YTE6OTk' });
    expect(readAuditFilters({ from: '2026-13-x' })).toEqual({});
    expect(readAuditFilters({ from: '2026-12-02', to: '2026-12-01' })).toEqual({});
  });

  it('turns Kathmandu days into instants for the list', () => {
    expect(toListFilters({ from: '2026-11-01', to: '2026-11-30' })).toEqual({
      from: '2026-11-01T00:00:00+05:45',
      to: '2026-11-30T23:59:59.999+05:45',
      limit: 25,
    });
    const withCursor = toListFilters({ cursor: 'YTE6OTk' });
    expect(withCursor).toEqual({ cursor: 'YTE6OTk', limit: 25 });
    expect(Object.keys(withCursor)).toEqual(['cursor', 'limit']);
  });

  it('the export request has no cursor and no limit', () => {
    const request = toExportRequest({ actorId: 'u1', cursor: 'YTE6OQ' });
    expect(request).toEqual({ actorId: 'u1' });
    expect(Object.keys(request)).toEqual(['actorId']);
  });

  it('the export link carries the URL filters', () => {
    expect(exportHref({ from: '2026-11-01', action: 'x', cursor: 'YTE6OQ' })).toBe(
      '/settings/audit/export?from=2026-11-01&action=x',
    );
    expect(exportHref({})).toBe('/settings/audit/export');
  });
});
