// Record builder of the cross-tenant suite for invoice holds (unit C24): a draft invoice of tenant A with one open
// hold, so POST /v1/receivables/invoice-holds/:id/resolve addresses a real row. The routes under
// /v1/receivables/invoices/:id/holds belong to the /v1/receivables/invoices family, which is already pending.
import { createParty } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/receivables/invoice-holds'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { partyId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        kind: 'customer',
      });
      return inBuilderTx(ctx, scope, async (client) => {
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
           VALUES ($1, $2, $3, 'Cross tenant buyer', $4, 'Street 1', 'Kathmandu')`,
          [partyId, scope.tenantId, `CUS-${partyId.slice(0, 8)}`, `cross tenant buyer-${partyId}`],
        );
        const invoice = await client.query<{ id: string }>(
          `INSERT INTO app.invoices
             (tenant_id, organization_id, kind, customer_party_id, manual_reason, currency, subtotal,
              discount_amount, taxable_vat_amount, tax_amount, total)
           VALUES ($1, $2, 'tax_invoice', $3, 'Cross tenant probe', 'NPR', 100, 0, 100, 0, 100)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, partyId],
        );
        const hold = await client.query<{ id: string }>(
          `INSERT INTO app.invoice_holds (tenant_id, organization_id, invoice_id, kind, reason, opened_by)
           VALUES ($1, $2, $3, 'on_hold', 'Cross tenant probe', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, invoice.rows[0]!.id, ctx.userA],
        );
        return { id: hold.rows[0]!.id };
      });
    },
    bodies: {
      'POST /v1/receivables/invoice-holds/:id/resolve': {
        resolution: 'Cross tenant probe',
        expectedVersion: 1,
      },
    },
  },
];
