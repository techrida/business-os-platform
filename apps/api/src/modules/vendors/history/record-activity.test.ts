import type { AuditEventDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { activityDetail, activityLabel, toActivityRows } from './record-activity';

const BASE_EVENT: AuditEventDto = {
  id: '1',
  tenantId: '0b6f8a52-6c1a-4f43-9a8e-0f3e3a3b2c11',
  organizationId: '1b6f8a52-6c1a-4f43-9a8e-0f3e3a3b2c11',
  chainMonth: '2026-12-01',
  seq: 1,
  occurredAt: '2026-12-15T10:30:00+05:45',
  actorKind: 'user',
  actorId: '2b6f8a52-6c1a-4f43-9a8e-0f3e3a3b2c11',
  actorDisplayName: 'Asha Rai',
  action: 'procurement.pr.created',
  entityType: 'purchase_requests',
  entityId: '3b6f8a52-6c1a-4f43-9a8e-0f3e3a3b2c11',
  before: null,
  after: null,
  meta: null,
  canonical: { before: null, after: null, meta: null },
  ip: null,
  userAgent: null,
  correlationId: 'test',
  prevHash: '00',
  hash: '11',
};

function event(action: string, id: string, over: Partial<AuditEventDto> = {}): AuditEventDto {
  return { ...BASE_EVENT, action, id, ...over };
}

describe('activityLabel (S11 section 11 H1–H2)', () => {
  it.each([
    ['procurement.pr.created', 'Request created'],
    ['procurement.pr.updated', 'Request edited'],
    ['procurement.pr.submitted', 'Sent for approval'],
    ['procurement.pr.cancelled', 'Request cancelled'],
    ['procurement.po.issued', 'Order issued'],
    ['procurement.po.amendment_submitted', 'Amendment sent for approval'],
    ['procurement.po.amended', 'Order amended'],
    ['procurement.po.vendor_change_submitted', 'Change of vendor sent for approval'],
    ['procurement.po.vendor_changed', 'Vendor changed'],
    ['procurement.po.recreated', 'Order recreated'],
    ['procurement.po.cancelled', 'Order cancelled'],
    ['procurement.po.short_closed', 'Order short-closed'],
    ['vendor.kind_country_changed', 'Kind or country changed'],
    ['vendor.kyb_reset', 'Verification restarted'],
    ['vendor.kyc_submitted', 'Sent for verification'],
    ['vendor.created_with_same_name', 'Created with the same name as another vendor'],
    ['vendor.approved', 'Approved'],
    ['vendor.suspended', 'Suspended'],
    ['vendor.blocked', 'Blocked'],
    ['vendor.archived', 'Archived'],
  ])('labels %s', (action, label) => {
    expect(activityLabel(action)).toBe(label);
  });

  it('falls back to a readable label', () => {
    expect(activityLabel('procurement.po.amendment_approved')).toBe('Amendment approved');
  });
});

describe('activityDetail (S11 section 11 H3)', () => {
  it('shows kind and country changes without the PAN', () => {
    const detail = activityDetail(
      'vendor.kind_country_changed',
      { kind: 'local', country: 'NP', pan: '123' },
      { kind: 'foreign', country: 'US' },
    );
    expect(detail).toBe('Kind: local to foreign; Country: NP to US');
    expect(detail).not.toContain('123');
  });

  it('returns null for other actions, non-object values, and unchanged properties', () => {
    expect(activityDetail('vendor.blocked', {}, {})).toBeNull();
    expect(activityDetail('vendor.kind_country_changed', null, {})).toBeNull();
    expect(
      activityDetail(
        'vendor.kind_country_changed',
        { kind: 'local', country: 'NP' },
        { kind: 'local', country: 'NP' },
      ),
    ).toBeNull();
  });

  it('accepts absent values and interpolates them as the specified detail template does', () => {
    expect(activityDetail('vendor.kind_country_changed', {}, { kind: 'foreign' })).toBe(
      'Kind: undefined to foreign',
    );
  });

  it('returns only the activity row fields and never copies audit values', () => {
    const [row] = toActivityRows([
      event('vendor.kind_country_changed', '1', {
        before: { kind: 'local', country: 'NP', pan: '123' },
        after: { kind: 'foreign', country: 'US' },
        meta: { pan: '123' },
      }),
    ]);
    expect(Object.keys(row ?? {}).sort()).toEqual([
      'actorName',
      'detail',
      'id',
      'label',
      'occurredAt',
    ]);
    expect(JSON.stringify(row)).not.toContain('123');
  });
});

describe('toActivityRows (S11 section 11 H4–H5)', () => {
  it('drops row-trigger audit rows', () => {
    expect(
      toActivityRows([
        event('update', '1'),
        event('procurement.pr.created', '2'),
        event('insert', '3'),
      ]).map((row) => row.id),
    ).toEqual(['2']);
  });

  it('keeps the input order and caps the result at 50 rows', () => {
    const events = Array.from({ length: 60 }, (_, i) =>
      event('procurement.pr.created', String(i + 1)),
    );
    const rows = toActivityRows(events);
    expect(rows).toHaveLength(50);
    expect(rows[0]?.id).toBe('1');
  });
});
