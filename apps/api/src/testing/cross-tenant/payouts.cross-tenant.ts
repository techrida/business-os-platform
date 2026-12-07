// Record builder of the cross-tenant suite for the payout routes (unit F11): one recorded vendor payout of tenant A
// with one line and one clean proof, addressed as { id, docId, verId }. Every value that a unique key covers (PAN,
// bank fingerprint, bank reference) is drawn per build, so the suite can build it as often as it likes.
import { randomInt, randomUUID } from 'node:crypto';

import { createParty, createStaffUser } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

/** A well-formed id the payout routes accept, for bodies that must pass validation to reach the lookup. */
const PROBE_ID = '00000000-0000-4000-8000-000000000001';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/payouts', '/v1/payouts/proof-files/:docId/versions'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { userId: maker } = await createStaffUser(ctx.ownerPool, {
        ...scope,
        idpOrgId: ctx.tenantA.idpOrgId,
      });
      const { userId: checker } = await createStaffUser(ctx.ownerPool, {
        ...scope,
        idpOrgId: ctx.tenantA.idpOrgId,
      });
      const { partyId: vendorId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        kind: 'vendor',
        organizationId: scope.organizationId,
      });
      const tag = randomUUID().slice(0, 8);
      return inBuilderTx(ctx, scope, async (client) => {
        const values = [scope.tenantId, scope.organizationId];
        await client.query(
          `INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
           VALUES ($1, $2, $3, $4, 'approved', $5, $6)`,
          [
            vendorId,
            scope.tenantId,
            `Cross Tenant Vendor ${tag}`,
            String(randomInt(100_000_000, 999_999_999)),
            maker,
            checker,
          ],
        );
        await client.query(
          `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active) VALUES ($1, $2, $3, true)`,
          [...values, vendorId],
        );
        const vendorBank = await client.query<{ id: string }>(
          `INSERT INTO app.vendor_bank_accounts (tenant_id, vendor_id, bank_name, account_name, account_number_enc,
             account_fingerprint, last4, status, proposed_by, proposed_via)
           VALUES ($1, $2, 'Probe Bank', 'Cross Tenant Vendor', decode('00', 'hex'), $3, '4321', 'proposed', $4, 'staff')
           RETURNING id`,
          [scope.tenantId, vendorId, `fp-${randomUUID()}`, maker],
        );
        const bank = await client.query<{ id: string }>(
          `INSERT INTO app.company_bank_accounts (tenant_id, organization_id, name, bank_name, last4, currency, status)
           VALUES ($1, $2, $3, 'Probe Bank', 'CTP1', 'NPR', 'active') RETURNING id`,
          [...values, `Cross tenant probe ${tag}`],
        );
        const item = await client.query<{ id: string }>(
          `INSERT INTO app.open_items (tenant_id, organization_id, side, direction, vendor_party_id, source_type,
             source_id, currency, amount, amount_npr, fx_rate, document_date)
           VALUES ($1, $2, 'payable', 'credit', $3, 'vendor_bill', $4, 'NPR', 100, 100, 1, current_date)
           RETURNING id`,
          [...values, vendorId, randomUUID()],
        );
        const request = await client.query<{ id: string }>(
          `INSERT INTO app.payment_requests (tenant_id, organization_id, vendor_id, payment_type, currency,
             total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by)
           VALUES ($1, $2, $3, 'settlement', 'NPR', 100, $4, $5, '4321', 'approved', $6) RETURNING id`,
          [...values, vendorId, bank.rows[0]!.id, vendorBank.rows[0]!.id, ctx.userA],
        );
        const requestId = request.rows[0]!.id;
        const requestLine = await client.query<{ id: string }>(
          `INSERT INTO app.payment_request_lines (tenant_id, organization_id, payment_request_id, line_no,
             open_item_id, amount)
           VALUES ($1, $2, $3, 1, $4, 100) RETURNING id`,
          [...values, requestId, item.rows[0]!.id],
        );
        const payout = await client.query<{ id: string }>(
          `INSERT INTO app.payouts (tenant_id, organization_id, payee_kind, vendor_id, payment_request_id, method,
             from_bank_account_id, payee_bank_last4, currency, amount, paid_on, bank_reference, recorded_by)
           VALUES ($1, $2, 'vendor', $3, $4, 'bank_transfer', $5, '4321', 'NPR', 100, current_date, $6, $7)
           RETURNING id`,
          [...values, vendorId, requestId, bank.rows[0]!.id, `CT-${randomUUID()}`, ctx.userA],
        );
        const id = payout.rows[0]!.id;
        await client.query(
          `INSERT INTO app.payout_lines (tenant_id, organization_id, payout_id, line_no, source_kind,
             payment_request_line_id, open_item_id, amount)
           VALUES ($1, $2, $3, 1, 'payment_request_line', $4, $5, 100)`,
          [...values, id, requestLine.rows[0]!.id, item.rows[0]!.id],
        );
        // A proof file belongs to the payment request until a payout links it (owner type `payout`).
        const doc = await client.query<{ id: string }>(
          `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
           VALUES ($1, $2, 'payout', $3) RETURNING id`,
          [...values, requestId],
        );
        const docId = doc.rows[0]!.id;
        const version = await client.query<{ id: string }>(
          `INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
             declared_mime, size_bytes, storage_key, status)
           VALUES ($1, $2, $3, 1, 'slip.pdf', 'application/pdf', 1024, $4, 'clean') RETURNING id`,
          [...values, docId, `${scope.tenantId}/${randomUUID()}`],
        );
        await client.query(
          `INSERT INTO app.payout_proofs (tenant_id, organization_id, payout_id, document_id, created_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [...values, id, docId, ctx.userA],
        );
        return { id, docId, verId: version.rows[0]!.id };
      });
    },
    // Bodies that pass validation, so tenant B reaches the lookup and its 404 rather than a 400.
    bodies: {
      'PATCH /v1/payouts/:id': {
        expectedVersion: 1,
        payout: {
          paymentRequestId: PROBE_ID,
          method: 'bank_transfer',
          paidOn: '2026-11-09',
          lines: [
            {
              sourceKind: 'payment_request_line',
              paymentRequestLineId: PROBE_ID,
              amount: '100.00',
            },
          ],
        },
      },
      'POST /v1/payouts/:id/confirm': { expectedVersion: 1 },
      'POST /v1/payouts/:id/reject': { expectedVersion: 1, reason: 'Cross tenant probe' },
      'POST /v1/payouts/:id/withdraw': { expectedVersion: 1 },
      'POST /v1/payouts/:id/reverse': { expectedVersion: 1, reason: 'Cross tenant probe' },
      'POST /v1/payouts/:id/proofs': { documentId: PROBE_ID },
    },
  },
];
