// Test fixtures for delivery orders (P7 unit S28). Real rows through the owner pool or a withTx transaction:
// a confirmed sales order with its lines, and a draft delivery order with one line for the order's first line.
// Reusable by the delivery order integration tests and by S24's edited serial tests (8g).
import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../../platform/db/tx';

/** The customer, opportunity and tax code a confirmed sales order is seeded from. */
export interface ConfirmedOrderSeed {
  customerPartyId: string;
  opportunityId: string;
  taxCodeId: string;
}

export interface ConfirmedOrderLineInput {
  quantity: string;
  supplyKind: 'goods' | 'service';
  catalogItemId?: string;
}

export interface ConfirmedOrder {
  salesOrderId: string;
  number: string;
  lineIds: string[];
}

async function one(tx: DbTransaction, query: ReturnType<typeof sql>): Promise<string> {
  const result = await tx.execute<{ id: string }>(query);
  const id = result.rows[0]?.id;
  if (!id) throw new Error('fixture: insert returned no id');
  return id;
}

/**
 * A confirmed sales order with frozen lines: a quotation and its version, the `draft` order and its lines, then
 * the UPDATE to `confirmed` with its number, seq, fiscal year and confirmed_at (the order of C27: lines freeze
 * when the order is confirmed). The number is unique per build.
 */
export async function insertConfirmedSalesOrder(
  tx: DbTransaction,
  scope: TxScope,
  f: ConfirmedOrderSeed,
  lines: readonly ConfirmedOrderLineInput[],
): Promise<ConfirmedOrder> {
  const quotationId = await one(
    tx,
    sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${`QT-${randomUUID().slice(0, 8)}`},
                ${f.customerPartyId}, ${f.opportunityId}) RETURNING id`,
  );
  const versionId = await one(
    tx,
    sql`INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${quotationId}, 1, 'NPR', '2026-11-09', '2026-12-09') RETURNING id`,
  );
  const number = `SO-${randomUUID().slice(0, 8).toUpperCase()}`;
  const subtotal = lines.reduce((sum, line) => sum + Number(line.quantity) * 100, 0).toFixed(2);
  const nextSeq = await tx.execute<{ seq: number }>(
    sql`SELECT COALESCE(max(seq), 0) + 1 AS seq FROM app.sales_orders
         WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}`,
  );
  const seq = nextSeq.rows[0]?.seq ?? 1;
  const salesOrderId = await one(
    tx,
    sql`INSERT INTO app.sales_orders (tenant_id, organization_id, customer_party_id,
          quotation_id, quotation_version_id, status, currency, subtotal, discount_amount, taxable_amount,
          tax_amount, total, fx_rate, amount_npr, credit_days)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${f.customerPartyId},
          ${quotationId}, ${versionId}, 'draft', 'NPR', ${subtotal}, 0, ${subtotal}, 0, ${subtotal}, 1,
          ${subtotal}, 30) RETURNING id`,
  );

  const lineIds: string[] = [];
  for (const [index, line] of lines.entries()) {
    const gross = (Number(line.quantity) * 100).toFixed(2);
    lineIds.push(
      await one(
        tx,
        sql`INSERT INTO app.sales_order_lines (tenant_id, organization_id, sales_order_id, line_no,
              description, supply_kind, uom, quantity, unit_price, tax_code_id, gross, discount_alloc, taxable,
              catalog_item_id)
            VALUES (${scope.tenantId}, ${scope.organizationId}, ${salesOrderId}, ${index + 1},
              ${`Line ${index + 1}`}, ${line.supplyKind}, 'pcs', ${line.quantity}, 100.00, ${f.taxCodeId},
              ${gross}, 0, ${gross}, ${line.catalogItemId ?? null}) RETURNING id`,
      ),
    );
  }

  await tx.execute(
    sql`UPDATE app.sales_orders
        SET status = 'confirmed', number = ${number}, seq = ${seq}, fiscal_year = '2083/84',
            confirmed_at = now()
        WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND id = ${salesOrderId}`,
  );
  return { salesOrderId, number, lineIds };
}

export interface DeliveryOrderLineFixture {
  salesOrderId: string;
  itemId: string;
  warehouseId: string;
  createdBy: string;
  quantity?: string;
}

/**
 * Inserts a draft delivery order with one line for the first line of the sales order. Test-only; runs as the
 * owner pool or inside withTx.
 */
export async function insertDeliveryOrderLine(
  tx: DbTransaction,
  scope: TxScope,
  input: DeliveryOrderLineFixture,
): Promise<{ deliveryOrderId: string; deliveryOrderLineId: string }> {
  const head = await tx.execute<{ customer_party_id: string; sales_order_line_id: string }>(
    sql`SELECT so.customer_party_id,
               (SELECT sol.id FROM app.sales_order_lines sol
                 WHERE sol.tenant_id = so.tenant_id AND sol.organization_id = so.organization_id
                   AND sol.sales_order_id = so.id
                 ORDER BY sol.line_no ASC LIMIT 1) AS sales_order_line_id
          FROM app.sales_orders so
         WHERE so.tenant_id = ${scope.tenantId} AND so.organization_id = ${scope.organizationId}
           AND so.id = ${input.salesOrderId}`,
  );
  const row = head.rows[0];
  if (!row?.customer_party_id || !row.sales_order_line_id)
    throw new Error('fixture: sales order or its first line not found');
  const deliveryOrderId = await one(
    tx,
    sql`INSERT INTO app.delivery_orders (tenant_id, organization_id, sales_order_id, customer_party_id,
          warehouse_id, ship_to, created_by)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${input.salesOrderId}, ${row.customer_party_id},
          ${input.warehouseId},
          ${JSON.stringify({ line: 'Test street 1', city: 'Kathmandu', country: 'NP' })}::jsonb,
          ${input.createdBy}) RETURNING id`,
  );
  const deliveryOrderLineId = await one(
    tx,
    sql`INSERT INTO app.delivery_order_lines (tenant_id, organization_id, delivery_order_id, sales_order_id,
          line_no, sales_order_line_id, item_id, quantity)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${deliveryOrderId}, ${input.salesOrderId},
          1, ${row.sales_order_line_id}, ${input.itemId}, ${input.quantity ?? '1'}) RETURNING id`,
  );
  return { deliveryOrderId, deliveryOrderLineId };
}
