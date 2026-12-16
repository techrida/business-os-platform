// Record builder of the cross-tenant suite for the stock return routes (unit S34). Tenant A gets a draft customer
// return with its delivery order chain; the line-id parameter of the disposition route is a random id because the
// tenant B refusal happens at the return lookup before any line is read.
import { randomUUID } from 'node:crypto';

import { createParty } from '@bos/db';

import type { CrossTenantBuilder } from './builder';
import { inBuilderTx } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/returns', '/v1/inventory/returns/:id/lines'],
    controlRoute: 'GET /v1/inventory/returns/:id',
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { partyId: customerId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        kind: 'customer',
        organizationId: scope.organizationId,
      });
      return inBuilderTx(ctx, scope, async (client) => {
        const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, country, address_line,
             address_city)
           VALUES ($1, $2, $3, 'Cross Tenant Return Pvt. Ltd.', 'cross tenant return', 'NP', '1 Return Road',
                   'Kathmandu')`,
          [customerId, scope.tenantId, `CUS-${customerId.slice(0, 8)}`],
        );
        const warehouse = await client.query<{ id: string }>(
          `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `XTR${suffix}`, `Return warehouse ${suffix}`],
        );
        const warehouseId = warehouse.rows[0]!.id;

        const opportunity = await client.query<{ id: string }>(
          `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
           VALUES ($1, $2, $3, 'Cross tenant return', $4, $5, 'qualified')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `DEAL-${suffix}`, customerId, ctx.userA],
        );
        const opportunityId = opportunity.rows[0]!.id;

        const quotation = await client.query<{ id: string }>(
          `INSERT INTO app.quotations (tenant_id, organization_id, supply_type, number, customer_party_id,
             opportunity_id, owner_user_id)
           VALUES ($1, $2, 'goods', $3, $4, $5, $6)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            `QT-${suffix}`,
            customerId,
            opportunityId,
            ctx.userA,
          ],
        );
        const quotationId = quotation.rows[0]!.id;
        const version = await client.query<{ id: string }>(
          `INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no, currency,
             issue_date, valid_until, status)
           VALUES ($1, $2, $3, 1, 'NPR', '2026-01-01', '2027-01-01', 'draft')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, quotationId],
        );
        const versionId = version.rows[0]!.id;
        await client.query(`UPDATE app.quotations SET current_version_id = $1 WHERE id = $2`, [
          versionId,
          quotationId,
        ]);

        const salesOrder = await client.query<{ id: string }>(
          `INSERT INTO app.sales_orders (tenant_id, organization_id, customer_party_id, quotation_id,
             quotation_version_id, supply_type, status, currency, subtotal, discount_amount, taxable_amount,
             tax_amount, total, fx_rate, amount_npr, credit_days, created_by)
           VALUES ($1, $2, $3, $4, $5, 'goods', 'draft', 'NPR', 100, 0, 100, 0, 100, 1, 100, 30, $6)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, customerId, quotationId, versionId, ctx.userA],
        );
        const salesOrderId = salesOrder.rows[0]!.id;

        const deliveryOrder = await client.query<{ id: string }>(
          `INSERT INTO app.delivery_orders (tenant_id, organization_id, sales_order_id, customer_party_id,
             warehouse_id, ship_to, status, created_by)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'draft', $7)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            salesOrderId,
            customerId,
            warehouseId,
            JSON.stringify({ line: '1 Return Road', city: 'Kathmandu', country: 'NP' }),
            ctx.userA,
          ],
        );
        const deliveryOrderId = deliveryOrder.rows[0]!.id;

        const stockReturn = await client.query<{ id: string }>(
          `INSERT INTO app.stock_returns (tenant_id, organization_id, kind, delivery_order_id, party_id,
             party_kind, warehouse_id, reason, created_by)
           VALUES ($1, $2, 'customer', $3, $4, 'customer', $5, 'Cross tenant probe', $6)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            deliveryOrderId,
            customerId,
            warehouseId,
            ctx.userA,
          ],
        );
        return { id: stockReturn.rows[0]!.id, lineId: randomUUID() };
      });
    },
    bodies: {
      'POST /v1/inventory/returns/:id/authorise': { expectedVersion: 1 },
      'POST /v1/inventory/returns/:id/cancel': {
        expectedVersion: 1,
        reason: 'Cross tenant probe',
      },
      'POST /v1/inventory/returns/:id/receive': {
        expectedVersion: 1,
        receivedOn: '2026-01-01',
      },
      'POST /v1/inventory/returns/:id/lines/:lineId/disposition': {
        expectedVersion: 1,
        disposition: 'return_to_vendor',
      },
      'POST /v1/inventory/returns/:id/credit': {
        expectedVersion: 1,
        creditDocumentId: '11111111-1111-4111-8111-111111111111',
      },
      'POST /v1/inventory/returns/:id/dispatch': {
        expectedVersion: 1,
        dispatchedOn: '2026-01-01',
      },
      'POST /v1/inventory/returns/:id/settle': {
        expectedVersion: 1,
        replacementReceiptId: '11111111-1111-4111-8111-111111111111',
      },
    },
  },
];
