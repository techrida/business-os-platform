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
    expect(AuditHistoryQuerySchema.parse({ ...record, cursor: 'YTE6MTIz' }).cursor).toBe('YTE6MTIz');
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
