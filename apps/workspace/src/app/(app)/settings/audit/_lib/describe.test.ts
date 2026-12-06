import { describe, expect, it } from 'vitest';

import type { AuditEventDto } from '@bos/contracts';

import { auditActorLabel, auditRecordLabel, auditSummary } from './describe';

// The words of the audit log (X-S02): who made a change and one line about what changed.

describe('audit wording', () => {
  it('summary names a settings key and its version', () => {
    expect(
      auditSummary({
        entityType: 'settings',
        before: null,
        after: { key: 'tax.vat_rate', version: 3 },
      }),
    ).toBe('Setting tax.vat_rate (version 3)');
    expect(
      auditSummary({ entityType: 'settings', before: null, after: { key: 'tax.vat_rate' } }),
    ).toBe('Setting tax.vat_rate');
  });

  it('summary says created, deleted or which fields changed', () => {
    const summary = (before: unknown, after: unknown) =>
      auditSummary({ entityType: 'approval_request', before, after });
    expect(summary(null, { a: 1 })).toBe('Created');
    expect(summary({ a: 1 }, null)).toBe('Deleted');
    expect(summary({ a: 1, b: 2, c: 3 }, { a: 1, b: 5, d: 4 })).toBe('Changed: b, c, d');
    expect(
      summary(
        { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1 },
        { a: 2, b: 2, c: 2, d: 2, e: 2, f: 2, g: 2 },
      ),
    ).toBe('Changed: a, b, c, d, e and 2 more');
    expect(summary({ a: 1 }, { a: 1 })).toBe('No field changed');
    expect(summary(1, 2)).toBe('-');
  });

  it('actor label falls back by kind', () => {
    const label = (actorKind: string, actorDisplayName?: string | null) =>
      auditActorLabel({
        actorKind: actorKind as AuditEventDto['actorKind'],
        actorId: 'x',
        actorDisplayName,
      });
    expect(label('user', 'Dev Founder')).toBe('Dev Founder');
    expect(label('user')).toBe('Unknown person');
    expect(label('user', null)).toBe('Unknown person');
    expect(label('system')).toBe('System');
    expect(label('zitadel')).toBe('Sign-in service');
    expect(label('seed')).toBe('Setup data');
    expect(label('machine')).toBe('API client');
    expect(label('other')).toBe('other');
    expect(label('system', '  ')).toBe('System');
  });

  it('record label joins the type and the id', () => {
    expect(auditRecordLabel({ entityType: 'approval_request', entityId: 'r1' })).toBe(
      'approval_request r1',
    );
  });
});
