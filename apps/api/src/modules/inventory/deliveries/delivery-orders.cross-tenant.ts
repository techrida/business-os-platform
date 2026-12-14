// Record builder of the cross-tenant suite for delivery order routes (P7 units S28 and S29).
import { randomUUID } from 'node:crypto';

import { createParty } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

/** Well-formed UUIDs so reserve body validation passes and tenant B reaches the scoped lookup. */
const PROBE_LINE_ID = '00000000-0000-4000-8000-000000000001';
const PROBE_LOCATION_ID = '00000000-0000-4000-8000-000000000002';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/delivery-orders'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { partyId: customerPartyId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        kind: 'customer',
        organizationId: scope.organizationId,
      });
      return inBuilderTx(ctx, scope, async (client) => {
        const tag = `XT${randomUUID().slice(0, 8).toUpperCase()}`;
        const unitCode = tag.toLowerCase();
        const one = async (text: string, values: unknown[]): Promise<string> =>
          (await client.query<{ id: string }>(text, values)).rows[0]!.id;

        await client.query(
          `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, country,
             address_line, address_city)
           VALUES ($1, $2, $3, $4, $5, 'NP', '1 Probe Road', 'Kathmandu')`,
          [
            customerPartyId,
            scope.tenantId,
            `CUS-${customerPartyId.slice(0, 8)}`,
            `Cross Tenant Buyer ${tag}`,
            `cross tenant buyer ${customerPartyId}`,
          ],
        );

        const opportunityId = await one(
          `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id,
             owner_user_id, stage)
           VALUES ($1, $2, $3, 'Cross tenant deal', $4, $5, 'qualified')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `DEAL-${tag}`, customerPartyId, ctx.userA],
        );
        const taxCodeId = await one(
          `INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
           VALUES ($1, $2, 'Cross tenant VAT', 'vat', 1300, true, '2020-01-01')
           RETURNING id`,
          [scope.tenantId, `VAT-${tag}`],
        );
        const quotationId = await one(
          `INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `QT-${tag}`, customerPartyId, opportunityId],
        );
        const quotationVersionId = await one(
          `INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no,
             currency, issue_date, valid_until)
           VALUES ($1, $2, $3, 1, 'NPR', '2026-11-09', '2026-12-09')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, quotationId],
        );
        const salesOrderId = await one(
          `INSERT INTO app.sales_orders (tenant_id, organization_id, customer_party_id, quotation_id,
             quotation_version_id, status, currency, subtotal, discount_amount, taxable_amount,
             tax_amount, total, fx_rate, amount_npr, credit_days)
           VALUES ($1, $2, $3, $4, $5, 'draft', 'NPR', 200.00, 0, 200.00, 0, 200.00, 1, 200.00, 30)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, customerPartyId, quotationId, quotationVersionId],
        );

        const unitId = await one(
          `INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, $2) RETURNING id`,
          [scope.tenantId, unitCode],
        );
        const categoryId = await one(
          `INSERT INTO app.catalog_categories (tenant_id, code, name)
           VALUES ($1, $2, 'Cross tenant category')
           RETURNING id`,
          [scope.tenantId, tag],
        );
        const itemId = await one(
          `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
           VALUES ($1, $2, 'Cross tenant stock item', 'stock', 'none', $3, $4)
           RETURNING id`,
          [scope.tenantId, tag, unitId, categoryId],
        );
        const salesOrderLineId = await one(
          `INSERT INTO app.sales_order_lines (tenant_id, organization_id, sales_order_id, line_no,
             description, supply_kind, uom, quantity, unit_price, tax_code_id, gross, discount_alloc,
             taxable, catalog_item_id)
           VALUES ($1, $2, $3, 1, 'Cross tenant line', 'goods', $4, 2, 100.00, $5, 200.00, 0,
             200.00, $6)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, salesOrderId, unitCode, taxCodeId, itemId],
        );
        await client.query(
          `WITH next AS (
             SELECT coalesce(max(seq), 0) + 1 AS seq FROM app.sales_orders
              WHERE tenant_id = $1 AND organization_id = $2
           )
           UPDATE app.sales_orders so
              SET status = 'confirmed', number = $3, seq = next.seq, fiscal_year = '2083/84',
                  confirmed_at = now()
             FROM next
            WHERE so.tenant_id = $1 AND so.organization_id = $2 AND so.id = $4`,
          [scope.tenantId, scope.organizationId, `SO-${tag}`, salesOrderId],
        );

        const warehouseId = await one(
          `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
           VALUES ($1, $2, $3, 'Cross tenant warehouse')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, tag],
        );
        const id = await one(
          `INSERT INTO app.delivery_orders (tenant_id, organization_id, sales_order_id, customer_party_id,
             warehouse_id, ship_to, created_by)
           VALUES ($1, $2, $3, $4, $5,
             jsonb_build_object('line', '1 Test', 'city', 'Kathmandu', 'country', 'NP'), $6)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            salesOrderId,
            customerPartyId,
            warehouseId,
            ctx.userA,
          ],
        );
        await client.query(
          `INSERT INTO app.delivery_order_lines (tenant_id, organization_id, delivery_order_id, sales_order_id,
             line_no, sales_order_line_id, item_id, quantity)
           VALUES ($1, $2, $3, $4, 1, $5, $6, 1)`,
          [scope.tenantId, scope.organizationId, id, salesOrderId, salesOrderLineId, itemId],
        );
        return { id };
      });
    },
    bodies: {
      'GET /v1/inventory/delivery-orders/:id': undefined,
      'GET /v1/inventory/delivery-orders/:id/hold': undefined,
      'GET /v1/inventory/delivery-orders/:id/pdf': undefined,
      'PATCH /v1/inventory/delivery-orders/:id': {
        expectedVersion: 1,
        plannedOn: '2026-12-20',
      },
      'POST /v1/inventory/delivery-orders/:id/reserve': {
        expectedVersion: 1,
        lines: [{ lineId: PROBE_LINE_ID, locationId: PROBE_LOCATION_ID }],
      },
      'POST /v1/inventory/delivery-orders/:id/release': { expectedVersion: 1 },
      'POST /v1/inventory/delivery-orders/:id/dispatch': {
        expectedVersion: 1,
        dispatchedOn: '2026-12-05',
      },
      'POST /v1/inventory/delivery-orders/:id/acknowledge': {
        expectedVersion: 1,
        receivedByName: 'Cross Tenant Receiver',
        ackDocumentId: '00000000-0000-4000-8000-000000000003',
      },
      'POST /v1/inventory/delivery-orders/:id/pdf/retry': undefined,
      'POST /v1/inventory/delivery-orders/:id/cancel': {
        expectedVersion: 1,
        reason: 'Cross-tenant probe',
      },
    },
  },
];
