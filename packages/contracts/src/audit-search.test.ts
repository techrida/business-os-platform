// Shapes of the audit history, export and paging contracts (unit X-S01, R-39).
import { describe, expect, it } from 'vitest';

import {
  AUDIT_EXPORT_MAX_ROWS,
  AuditExportRequestSchema,
  AuditHistoryQuerySchema,
  AuditPageDtoSchema,
} from './audit.js';

const record = { entityType: 'memo', entityId: 'm1' };

describe('AuditHistoryQuerySchema: defaults and bounds', () => {
  it('defaults the limit to 25', () => {
    expect(AuditHistoryQuerySchema.parse(record)).toEqual({ ...record, limit: 25 });
  });

  it('takes limit 100 and a cursor', () => {
    expect(AuditHistoryQuerySchema.parse({ ...record, limit: '100' }).limit).toBe(100);
    expect(AuditHistoryQuerySchema.parse({ ...record, cursor: 'YTE6MTIz' }).cursor).toBe(
      'YTE6MTIz',
    );
  });

  it.each([
    ['limit 0', { ...record, limit: '0' }],
    ['limit 101', { ...record, limit: '101' }],
    ['a 41-character cursor', { ...record, cursor: 'a'.repeat(41) }],
    ['a cursor with +', { ...record, cursor: 'a+b' }],
    ['an empty cursor', { ...record, cursor: '' }],
    ['a missing entityId', { entityType: 'memo' }],
    ['an empty entityType', { entityType: '', entityId: 'm1' }],
  ])('refuses %s', (_name, input) => {
    expect(AuditHistoryQuerySchema.safeParse(input).success).toBe(false);
  });
});

describe('AuditExportRequestSchema: every filter optional, instants need an offset', () => {
  it('parses an empty body and an instant with an offset', () => {
    expect(AuditExportRequestSchema.parse({})).toEqual({});
    expect(AuditExportRequestSchema.safeParse({ from: '2026-11-01T00:00:00+05:45' }).success).toBe(
      true,
    );
  });

  it('refuses a bare date and a 201-character actor id', () => {
    expect(AuditExportRequestSchema.safeParse({ from: '2026-11-01' }).success).toBe(false);
    expect(AuditExportRequestSchema.safeParse({ actorId: 'x'.repeat(201) }).success).toBe(false);
  });

  it('refuses an unknown key instead of dropping it', () => {
    expect(AuditExportRequestSchema.safeParse({ actor_id: 'u-1' }).success).toBe(false);
    expect(AuditExportRequestSchema.safeParse({ actorId: 'u-1', extra: true }).success).toBe(false);
  });

  it('caps an export at 50,000 rows', () => {
    expect(AUDIT_EXPORT_MAX_ROWS).toBe(50000);
  });
});

describe('AuditPageDtoSchema: items and a nullable cursor', () => {
  it('needs the nextCursor key, null or a cursor', () => {
    expect(AuditPageDtoSchema.safeParse({ items: [], nextCursor: null }).success).toBe(true);
    expect(AuditPageDtoSchema.safeParse({ items: [], nextCursor: 'YTE6MTIz' }).success).toBe(true);
    expect(AuditPageDtoSchema.safeParse({ items: [] }).success).toBe(false);
  });
});
