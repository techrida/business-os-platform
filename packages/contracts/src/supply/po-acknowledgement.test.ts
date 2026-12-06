import { describe, expect, it } from 'vitest';

import { forbiddenPortalKeys } from '../portal-vendor.js';
import {
  AcknowledgePurchaseOrderBodySchema,
  RecordPoAcknowledgementBodySchema,
  VendorPortalPoAcknowledgementSchema,
} from './po-acknowledgement.js';

const PROOF_ID = '7f1c3f2e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';

const issuesOf = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  r.error?.issues.map((i) => i.path.join('.')) ?? [];

describe('purchase order acknowledgement contracts', () => {
  it('C1 cannot fulfil needs a note', () => {
    for (const schema of [AcknowledgePurchaseOrderBodySchema, RecordPoAcknowledgementBodySchema]) {
      const base = { versionNo: 1, evidenceDocumentId: PROOF_ID };
      const body = (extra: object) =>
        schema === AcknowledgePurchaseOrderBodySchema
          ? { versionNo: base.versionNo, ...extra }
          : { ...base, ...extra };
      const missing = schema.safeParse(body({ decision: 'cannot_fulfil' }));
      expect(missing.success).toBe(false);
      expect(issuesOf(missing)).toContain('note');
      expect(schema.safeParse(body({ decision: 'cannot_fulfil', note: 'No stock' })).success).toBe(
        true,
      );
      expect(schema.safeParse(body({ decision: 'acknowledged' })).success).toBe(true);
    }
  });

  it('C2 the staff record needs a proof id and the version', () => {
    const ok = { versionNo: 1, decision: 'acknowledged', evidenceDocumentId: PROOF_ID };
    expect(RecordPoAcknowledgementBodySchema.safeParse(ok).success).toBe(true);
    const { evidenceDocumentId: _drop, ...noProof } = ok;
    expect(RecordPoAcknowledgementBodySchema.safeParse(noProof).success).toBe(false);
    expect(RecordPoAcknowledgementBodySchema.safeParse({ ...ok, versionNo: 0 }).success).toBe(
      false,
    );
    expect(RecordPoAcknowledgementBodySchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('C3 the vendor view has no staff names, document id or note', () => {
    const ok = {
      versionNo: 2,
      state: 'acknowledged',
      promisedOn: '2026-11-20',
      acknowledgedAt: new Date('2026-11-10T06:00:00Z').toISOString(),
    };
    expect(VendorPortalPoAcknowledgementSchema.safeParse(ok).success).toBe(true);
    expect(VendorPortalPoAcknowledgementSchema.safeParse({ ...ok, note: 'x' }).success).toBe(
      false,
    );
    expect(
      VendorPortalPoAcknowledgementSchema.safeParse({ ...ok, acknowledgedByName: 'x' }).success,
    ).toBe(false);
    expect(forbiddenPortalKeys(VendorPortalPoAcknowledgementSchema.parse(ok))).toEqual([]);
  });
});
