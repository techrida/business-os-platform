// C18 contract additions: intended invoices on a payment submit, the shared rejection reason, the nine-field portal
// payment item, the portal list query and the payment term snapshot.
// Run with: pnpm --filter @bos/contracts exec vitest run src/payments-p7.test.ts
import { describe, expect, it } from 'vitest';

import { PortalListQuerySchema } from './contract-signing.js';
import { PaymentTermSnapshotSchema } from './quotations.js';
import {
  PaymentDtoSchema,
  PortalPaymentListItemSchema,
  PortalSubmitPaymentBodySchema,
  SubmitPaymentBodySchema,
} from './receivables.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const portalBody = {
  currency: 'NPR',
  amount: '1000.00',
  method: 'bank_transfer',
  receivedOn: '2026-11-05',
  proofDocumentIds: [uuid(9999)],
};
const staffBody = { customerId: uuid(8888), ...portalBody };

const portalItem = {
  id: uuid(1),
  status: 'rejected',
  number: null,
  method: 'bank_transfer',
  currency: 'NPR',
  amount: '600.00',
  receivedOn: '2026-11-08',
  bankReference: null,
  rejectionReason: 'Slip unreadable',
};

const payment = {
  id: uuid(1),
  customerId: uuid(2),
  status: 'submitted',
  method: 'bank_transfer',
  currency: 'NPR',
  amount: '1000.00',
  tdsWithheld: '0.00',
  withholdingCode: null,
  settles: '1000.00',
  receivedOn: '2026-11-05',
  bankReference: null,
  npr: null,
  submittedBy: uuid(3),
  submittedVia: 'portal',
  verifiedBy: null,
  verifiedAt: null,
  rejectionReason: null,
  number: null,
  fiscalYear: null,
  proofDocumentIds: [uuid(4)],
  unallocatedAmount: '0.00',
  version: 1,
  createdAt: '2026-11-08T05:45:00.000Z',
  updatedAt: '2026-11-08T05:45:00.000Z',
};

describe('C18 payment contracts', () => {
  it('submit bodies take up to 50 intended invoices and default to none', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => uuid(i + 1));
    const fiftyOne = Array.from({ length: 51 }, (_, i) => uuid(i + 1));
    for (const [schema, body] of [
      [PortalSubmitPaymentBodySchema, portalBody],
      [SubmitPaymentBodySchema, staffBody],
    ] as const) {
      expect(schema.parse(body).intendedInvoiceIds).toEqual([]);
      expect(schema.safeParse({ ...body, intendedInvoiceIds: fifty }).success).toBe(true);
      expect(schema.safeParse({ ...body, intendedInvoiceIds: fiftyOne }).success).toBe(false);
      expect(schema.safeParse({ ...body, intendedInvoiceIds: ['x'] }).success).toBe(false);
    }
  });

  it('the portal payment item has nine fields and a nullable rejection reason', () => {
    expect(Object.keys(PortalPaymentListItemSchema.shape)).toHaveLength(9);
    expect(PortalPaymentListItemSchema.safeParse(portalItem).success).toBe(true);
    expect(
      PortalPaymentListItemSchema.safeParse({ ...portalItem, rejectionReason: null }).success,
    ).toBe(true);
    const { rejectionReason: _dropped, ...withoutReason } = portalItem;
    expect(PortalPaymentListItemSchema.safeParse(withoutReason).success).toBe(false);
    expect(PortalPaymentListItemSchema.safeParse({ ...portalItem, extra: 1 }).success).toBe(false);
  });

  it('a staff payment shares its reason only when rejected', () => {
    expect(PaymentDtoSchema.safeParse({ ...payment, rejectionReasonShared: true }).success).toBe(
      false,
    );
    expect(
      PaymentDtoSchema.safeParse({
        ...payment,
        status: 'rejected',
        rejectionReason: 'Slip unreadable',
        rejectionReasonShared: true,
      }).success,
    ).toBe(true);
    const parsed = PaymentDtoSchema.parse(payment);
    expect(parsed.rejectionReasonShared).toBe(false);
    expect(parsed.paymentNoticesOn).toBe(false);
    expect(parsed.intendedInvoices).toEqual([]);
  });

  it('portal list query defaults to page 1 of 25 and refuses bad values', () => {
    expect(PortalListQuerySchema.parse({})).toEqual({ page: 1, limit: 25 });
    expect(PortalListQuerySchema.parse({ page: '2', limit: '100' })).toEqual({
      page: 2,
      limit: 100,
    });
    expect(PortalListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(PortalListQuerySchema.safeParse({ page: '0' }).success).toBe(false);
    expect(PortalListQuerySchema.safeParse({ offset: '0' }).success).toBe(false);
    const term = { id: uuid(5), code: 'NET15', name: 'Net 15', netDays: 15 };
    expect(PaymentTermSnapshotSchema.safeParse(term).success).toBe(true);
    expect(PaymentTermSnapshotSchema.safeParse({ ...term, netDays: 366 }).success).toBe(false);
  });
});
