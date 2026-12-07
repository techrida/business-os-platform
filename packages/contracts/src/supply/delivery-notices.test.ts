import { describe, expect, it } from 'vitest';

import { forbiddenPortalKeys } from '../portal-vendor.js';
import {
  CreateVendorDeliveryNoticeBodySchema,
  VendorDeliveryNoticeViewSchema,
  type VendorDeliveryNoticeView,
} from './delivery-notices.js';

const PO = '7f8d3a52-1c4e-4b8a-9d2f-0a1b2c3d4e5f';
const LINE = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const DOC = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';

const ok: VendorDeliveryNoticeView = {
  id: '3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f',
  purchaseOrderId: PO,
  purchaseOrderNumber: 'PO-QA-1',
  vendorReference: 'CH-1',
  dispatchedOn: '2026-12-01',
  expectedOn: null,
  status: 'submitted',
  documents: [{ documentId: DOC, filename: 'challan.pdf', scanStatus: 'clean' }],
  lines: [{ poLineId: LINE, lineNo: 1, description: '24-port switch', quantity: '2.0000' }],
  createdAt: '2026-12-01T05:00:00.000Z',
};

describe('CreateVendorDeliveryNoticeBodySchema', () => {
  const body = {
    purchaseOrderId: PO,
    vendorReference: 'CH-1',
    dispatchedOn: '2026-12-01',
    expectedOn: '2026-12-03',
    note: 'Fragile',
    documentIds: [DOC],
    lines: [{ poLineId: LINE, quantity: '2' }],
  };
  const parses = (value: unknown) => CreateVendorDeliveryNoticeBodySchema.safeParse(value).success;

  it('needs one to ten files and a challan of at most 100 characters', () => {
    expect(parses(body)).toBe(true);
    expect(parses({ ...body, documentIds: [] })).toBe(false);
    expect(parses({ ...body, documentIds: Array.from({ length: 11 }, () => DOC) })).toBe(false);
    expect(parses({ ...body, vendorReference: 'C'.repeat(101) })).toBe(false);
    expect(parses({ ...body, vendorReference: 'C'.repeat(100) })).toBe(true);
    expect(parses({ ...body, lines: [{ poLineId: LINE, quantity: '0' }] })).toBe(false);
  });
});

describe('VendorDeliveryNoticeViewSchema', () => {
  it('the delivery notice view has no note key and passes the portal guard', () => {
    expect(VendorDeliveryNoticeViewSchema.safeParse(ok).success).toBe(true);
    expect(VendorDeliveryNoticeViewSchema.safeParse({ ...ok, note: 'x' }).success).toBe(false);
    expect(forbiddenPortalKeys(ok)).toEqual([]);
  });
});
