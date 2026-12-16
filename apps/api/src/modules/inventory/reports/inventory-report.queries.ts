import type { InventoryReportName, StoreDeskView } from '@bos/contracts';
import { onOrderQuantities } from '../stock/read/on-order';
import { sourceNumbers } from '../stock/source-numbers';
import { sql, type SQL } from 'drizzle-orm';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import {
  allocateValue,
  INVENTORY_EXPORT_MAX_ROWS,
  ON_HAND_SERIAL_STATUSES,
  WARRANTY_DEFAULT_DAYS,
  money2,
  percent1,
  quantityText,
  statusText,
  type ReportFilter,
  type ReportPage,
  type ReportRead,
  type ReportRow,
} from './inventory-report.rules';

const exportLimit = INVENTORY_EXPORT_MAX_ROWS + 1;

function str(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return value.toString();
  }
  return null;
}

function quantity(value: unknown): string | null {
  const raw = str(value);
  return raw === null ? null : quantityText(raw);
}

function money(value: unknown): string | null {
  const raw = str(value);
  return raw === null ? null : money2(raw);
}

function int(value: unknown): number {
  return Number(value ?? 0);
}

function pageSql(page: ReportPage | null) {
  return page ? sql`LIMIT ${page.limit} OFFSET ${page.offset}` : sql`LIMIT ${exportLimit}`;
}

function uuidArray(values: readonly string[]) {
  return sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}::uuid`),
    sql`, `,
  )}]::uuid[]`;
}

function textArray(values: readonly string[]) {
  return sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}::text`),
    sql`, `,
  )}]::text[]`;
}

function idFilter(column: ReturnType<typeof sql>, values: readonly string[] | undefined) {
  return values?.length ? sql`AND ${column} = ANY(${uuidArray(values)})` : sql``;
}

function dateFrom(column: ReturnType<typeof sql>, date: string | undefined) {
  return date ? sql`AND ${column} >= ${date}::date` : sql``;
}

function dateTo(column: ReturnType<typeof sql>, date: string | undefined) {
  return date ? sql`AND ${column} <= ${date}::date` : sql``;
}

function pagedRows<T>(rows: T[], _page: ReportPage | null): { rows: T[]; total: number } {
  const first = rows[0] as { total_count?: unknown } | undefined;
  const total = int(first?.total_count);
  return { rows, total };
}

function outputPage(rows: ReportRow[], total: number, _page: ReportPage | null): ReportRead {
  return { rows, total, totals: null };
}

function scopeWhere(alias: string, scope: TxScope) {
  return sql`${sql.raw(`${alias}.tenant_id`)} = ${scope.tenantId} AND ${sql.raw(`${alias}.organization_id`)} = ${scope.organizationId}`;
}

async function valuation(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
  today: string,
): Promise<ReportRead> {
  const asOf = filter.asOf ?? today;
  const groups = await tx.execute<{
    item_id: string;
    item_code: string;
    item_name: string;
    category_name: string | null;
    unit_code: string;
    warehouse_id: string;
    warehouse_code: string;
    quantity: string;
  }>(sql`SELECT m.item_id, i.code AS item_code, i.name AS item_name, c.name AS category_name,
      u.code AS unit_code, m.warehouse_id, w.code AS warehouse_code,
      sum(m.quantity)::text AS quantity
    FROM app.stock_movements m
    INNER JOIN app.catalog_items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
    INNER JOIN app.sales_units u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    LEFT JOIN app.catalog_categories c ON c.tenant_id = i.tenant_id AND c.id = i.category_id
    INNER JOIN app.warehouses w ON w.tenant_id = m.tenant_id AND w.organization_id = m.organization_id AND w.id = m.warehouse_id
    WHERE ${scopeWhere('m', scope)} AND m.occurred_on <= ${asOf}::date AND m.warehouse_id IS NOT NULL
      ${filter.itemId ? sql`AND m.item_id = ${filter.itemId}` : sql``}
      ${idFilter(sql`i.category_id`, filter.categoryId)}
    GROUP BY m.item_id, i.code, i.name, c.name, u.code, m.warehouse_id, w.code
    HAVING sum(m.quantity) <> 0
    ORDER BY i.code, w.code, m.item_id, m.warehouse_id`);
  const groupRows = groups.rows;
  if (!groupRows.length) return { rows: [], total: 0, totals: { valueNpr: '0.00' } };
  const itemIds = [...new Set(groupRows.map((row) => row.item_id))];
  const values = await tx.execute<{
    item_id: string;
    value_npr: string;
  }>(sql`SELECT item_id, sum(value_npr)::text AS value_npr
    FROM app.stock_movements
    WHERE ${scopeWhere('app.stock_movements', scope)} AND occurred_on <= ${asOf}::date AND item_id = ANY(${uuidArray(itemIds)})
    GROUP BY item_id`);
  const itemValues = new Map(values.rows.map((row) => [row.item_id, row.value_npr]));
  const serialValues = filter.asOf
    ? []
    : (
        await tx.execute<{
          item_id: string;
          warehouse_id: string;
          value_npr: string;
        }>(sql`SELECT s.item_id, s.warehouse_id, sum(s.cost_npr)::text AS value_npr
        FROM app.stock_serials s
        INNER JOIN app.catalog_items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id AND i.tracking = 'serial'
        WHERE ${scopeWhere('s', scope)} AND s.item_id = ANY(${uuidArray(itemIds)})
          AND s.status = ANY(${textArray(ON_HAND_SERIAL_STATUSES)})
        GROUP BY s.item_id, s.warehouse_id`)
      ).rows;
  const serialByPlace = new Map(
    serialValues.map((row) => [`${row.item_id}:${row.warehouse_id}`, row.value_npr]),
  );

  const byItem = new Map<string, typeof groupRows>();
  for (const row of groupRows) byItem.set(row.item_id, [...(byItem.get(row.item_id) ?? []), row]);
  const rows: ReportRow[] = [];
  for (const [itemId, itemGroups] of byItem) {
    const serialItem = serialByPlace.has(`${itemId}:${itemGroups[0]?.warehouse_id}`);
    const shares = serialItem
      ? itemGroups.map((row) => money2(serialByPlace.get(`${itemId}:${row.warehouse_id}`) ?? '0'))
      : allocateValue(
          itemValues.get(itemId) ?? '0',
          itemGroups.map((row) => row.quantity),
        );
    itemGroups.forEach((row, index) => {
      if (filter.warehouseId?.length && !filter.warehouseId.includes(row.warehouse_id)) return;
      rows.push({
        item: row.item_code,
        itemHref: `/inventory/items/${row.item_id}`,
        itemName: row.item_name,
        category: row.category_name,
        warehouse: row.warehouse_code,
        quantity: quantityText(row.quantity),
        unit: row.unit_code,
        valueNpr: shares[index] ?? '0.00',
      });
    });
  }
  const total = rows.length;
  const selected = page
    ? rows.slice(page.offset, page.offset + page.limit)
    : rows.slice(0, exportLimit);
  const valueTotal = rows.reduce((sum, row) => sum + Number(row.valueNpr ?? 0), 0);
  return { rows: selected, total, totals: { valueNpr: money2(valueTotal) } };
}

async function movements(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const where = sql`${scopeWhere('m', scope)}
    ${dateFrom(sql`m.occurred_on`, filter.from)} ${dateTo(sql`m.occurred_on`, filter.to)}
    ${filter.warehouseId?.length ? sql`AND m.warehouse_id = ANY(${uuidArray(filter.warehouseId)})` : sql``}
    ${filter.itemId ? sql`AND m.item_id = ${filter.itemId}` : sql``}
    ${idFilter(sql`i.category_id`, filter.categoryId)}`;
  const result = await tx.execute<{
    id: string;
    occurred_on: string;
    movement_type: string;
    source_type: string;
    source_id: string;
    item_id: string;
    item_code: string;
    item_name: string;
    warehouse_code: string | null;
    location_code: string | null;
    batch_no: string | null;
    quantity: string;
    value_npr: string;
    total_count: string;
  }>(sql`SELECT m.id, m.occurred_on::text AS occurred_on, m.movement_type, m.source_type, m.source_id,
      m.item_id, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code,
      l.code AS location_code, b.batch_no, m.quantity::text AS quantity, m.value_npr::text AS value_npr,
      count(*) OVER()::text AS total_count
    FROM app.stock_movements m
    INNER JOIN app.catalog_items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
    LEFT JOIN app.warehouses w ON w.tenant_id = m.tenant_id AND w.organization_id = m.organization_id AND w.id = m.warehouse_id
    LEFT JOIN app.warehouse_locations l ON l.tenant_id = m.tenant_id AND l.organization_id = m.organization_id AND l.id = m.location_id
    LEFT JOIN app.stock_batches b ON b.tenant_id = m.tenant_id AND b.organization_id = m.organization_id AND b.id = m.batch_id
    WHERE ${where}
    ORDER BY m.occurred_on DESC, m.movement_seq DESC, m.id DESC ${pageSql(page)}`);
  const { rows: pageRows, total } = pagedRows(result.rows, page);
  const numbers = await sourceNumbers(
    tx,
    scope,
    pageRows.map((row) => ({
      sourceType: row.source_type as import('@bos/contracts').StockMovementSourceType,
      sourceId: row.source_id,
    })),
  );
  return outputPage(
    pageRows.map((row) => ({
      occurredOn: row.occurred_on,
      type: statusText(row.movement_type),
      document: numbers.get(`${row.source_type}:${row.source_id}`) ?? null,
      item: row.item_code,
      itemHref: `/inventory/items/${row.item_id}`,
      itemName: row.item_name,
      warehouse: row.warehouse_code,
      location: row.location_code,
      batch: row.batch_no,
      quantity: quantityText(row.quantity),
      valueNpr: money2(row.value_npr),
    })),
    total,
    page,
  );
}

async function serials(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const result = await tx.execute<{
    id: string;
    serial_no: string;
    status: string;
    item_id: string;
    item_code: string;
    item_name: string;
    warehouse_code: string | null;
    location_code: string | null;
    customer_name: string | null;
    vendor_warranty_until: string | null;
    customer_warranty_until: string | null;
    cost_npr: string;
    total_count: string;
  }>(sql`SELECT s.id, s.serial_no, s.status, s.item_id, i.code AS item_code, i.name AS item_name,
      w.code AS warehouse_code, l.code AS location_code, c.legal_name AS customer_name,
      s.vendor_warranty_until::text AS vendor_warranty_until, s.customer_warranty_until::text AS customer_warranty_until,
      s.cost_npr::text AS cost_npr, count(*) OVER()::text AS total_count
    FROM app.stock_serials s
    INNER JOIN app.catalog_items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
    LEFT JOIN app.warehouses w ON w.tenant_id = s.tenant_id AND w.organization_id = s.organization_id AND w.id = s.warehouse_id
    LEFT JOIN app.warehouse_locations l ON l.tenant_id = s.tenant_id AND l.organization_id = s.organization_id AND l.id = s.location_id
    LEFT JOIN app.customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_party_id
    WHERE ${scopeWhere('s', scope)} ${filter.warehouseId?.length ? sql`AND s.warehouse_id = ANY(${uuidArray(filter.warehouseId)})` : sql``}
      ${filter.itemId ? sql`AND s.item_id = ${filter.itemId}` : sql``} ${idFilter(sql`i.category_id`, filter.categoryId)}
    ORDER BY i.code, lower(s.serial_no), s.id ${pageSql(page)}`);
  const { rows, total } = pagedRows(result.rows, page);
  return outputPage(
    rows.map((row) => ({
      serialNo: row.serial_no,
      serialNoHref: `/inventory/serials/${row.id}`,
      item: row.item_code,
      itemName: row.item_name,
      status: statusText(row.status),
      warehouse: row.warehouse_code,
      location: row.location_code,
      customer: row.customer_name,
      vendorWarrantyUntil: row.vendor_warranty_until,
      customerWarrantyUntil: row.customer_warranty_until,
      costNpr: money2(row.cost_npr),
    })),
    total,
    page,
  );
}

async function batches(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const result = await tx.execute<{
    id: string;
    batch_no: string;
    expiry_on: string | null;
    item_id: string;
    item_code: string;
    item_name: string;
    quantity: string;
    total_count: string;
  }>(sql`SELECT b.id, b.batch_no, b.expiry_on::text AS expiry_on, b.item_id, i.code AS item_code, i.name AS item_name,
      COALESCE((SELECT sum(bal.quantity)::text FROM app.stock_balances bal
        WHERE bal.tenant_id = b.tenant_id AND bal.organization_id = b.organization_id AND bal.batch_id = b.id
          ${filter.warehouseId?.length ? sql`AND bal.warehouse_id = ANY(${uuidArray(filter.warehouseId)})` : sql``}), '0') AS quantity,
      count(*) OVER()::text AS total_count
    FROM app.stock_batches b INNER JOIN app.catalog_items i ON i.tenant_id = b.tenant_id AND i.id = b.item_id
    WHERE ${scopeWhere('b', scope)} ${filter.itemId ? sql`AND b.item_id = ${filter.itemId}` : sql``}
      ${idFilter(sql`i.category_id`, filter.categoryId)}
    ORDER BY b.expiry_on ASC NULLS LAST, i.code, b.batch_no, b.id ${pageSql(page)}`);
  const { rows, total } = pagedRows(result.rows, page);
  return outputPage(
    rows.map((row) => ({
      batchNo: row.batch_no,
      item: row.item_code,
      itemHref: `/inventory/items/${row.item_id}`,
      itemName: row.item_name,
      expiryOn: row.expiry_on,
      quantity: quantityText(row.quantity),
    })),
    total,
    page,
  );
}

async function deliveries(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const result = await tx.execute<{
    id: string;
    number: string;
    dispatched_on: string;
    customer_name: string;
    warehouse_code: string;
    status: string;
    delivered_on: string | null;
    total_count: string;
  }>(sql`SELECT d.id, d.number, d.dispatched_on::text AS dispatched_on, c.legal_name AS customer_name,
      w.code AS warehouse_code, d.status,
      (d.acknowledged_at AT TIME ZONE 'Asia/Kathmandu')::date::text AS delivered_on,
      count(*) OVER()::text AS total_count
    FROM app.delivery_orders d
    INNER JOIN app.customers c ON c.tenant_id = d.tenant_id AND c.id = d.customer_party_id
    INNER JOIN app.warehouses w ON w.tenant_id = d.tenant_id AND w.organization_id = d.organization_id AND w.id = d.warehouse_id
    WHERE ${scopeWhere('d', scope)} AND d.status IN ('dispatched', 'delivered')
      ${dateFrom(sql`d.dispatched_on`, filter.from)} ${dateTo(sql`d.dispatched_on`, filter.to)}
      ${filter.warehouseId?.length ? sql`AND d.warehouse_id = ANY(${uuidArray(filter.warehouseId)})` : sql``}
      ${
        filter.categoryId?.length || filter.itemId
          ? sql`AND EXISTS (SELECT 1 FROM app.delivery_order_lines dl
        INNER JOIN app.catalog_items ci ON ci.tenant_id = dl.tenant_id AND ci.id = dl.item_id
        WHERE dl.tenant_id = d.tenant_id AND dl.organization_id = d.organization_id AND dl.delivery_order_id = d.id
          ${filter.itemId ? sql`AND dl.item_id = ${filter.itemId}` : sql``} ${idFilter(sql`ci.category_id`, filter.categoryId)})`
          : sql``
      }
    ORDER BY d.dispatched_on DESC, d.number DESC, d.id DESC ${pageSql(page)}`);
  const { rows, total } = pagedRows(result.rows, page);
  const orderIds = rows.map((row) => row.id);
  const lineTotals = orderIds.length
    ? (
        await tx.execute<{
          delivery_order_id: string;
          lines: string;
          cost_npr: string | null;
        }>(sql`SELECT delivery_order_id,
        count(*)::text AS lines, sum(cost_npr)::text AS cost_npr FROM app.delivery_order_lines
        WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND delivery_order_id = ANY(${uuidArray(orderIds)})
        GROUP BY delivery_order_id`)
      ).rows
    : [];
  const totalsByOrder = new Map(lineTotals.map((line) => [line.delivery_order_id, line]));
  return outputPage(
    rows.map((row) => {
      const lines = totalsByOrder.get(row.id);
      return {
        number: row.number,
        numberHref: `/inventory/deliveries/${row.id}`,
        dispatchedOn: row.dispatched_on,
        customer: row.customer_name,
        warehouse: row.warehouse_code,
        status: statusText(row.status),
        deliveredOn: row.delivered_on,
        lines: quantityText(lines?.lines ?? '0'),
        costNpr: money(lines?.cost_npr),
      };
    }),
    total,
    page,
  );
}

async function returns(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const result = await tx.execute<{
    id: string;
    number: string | null;
    kind: string;
    customer_name: string | null;
    vendor_name: string | null;
    delivery_number: string | null;
    purchase_number: string | null;
    status: string;
    date: string;
    total_count: string;
  }>(sql`SELECT r.id, r.number, r.kind, c.legal_name AS customer_name, v.legal_name AS vendor_name,
      d.number AS delivery_number, po.number AS purchase_number, r.status,
      (r.created_at AT TIME ZONE 'Asia/Kathmandu')::date::text AS date, count(*) OVER()::text AS total_count
    FROM app.stock_returns r
    LEFT JOIN app.delivery_orders d ON d.tenant_id = r.tenant_id AND d.organization_id = r.organization_id AND d.id = r.delivery_order_id
    LEFT JOIN app.purchase_orders po ON po.tenant_id = r.tenant_id AND po.organization_id = r.organization_id AND po.id = r.purchase_order_id
    LEFT JOIN app.customers c ON c.tenant_id = r.tenant_id AND c.id = r.party_id
    LEFT JOIN app.vendors v ON v.tenant_id = r.tenant_id AND v.id = r.party_id
    WHERE ${scopeWhere('r', scope)}
      ${dateFrom(sql`(r.created_at AT TIME ZONE 'Asia/Kathmandu')::date`, filter.from)}
      ${dateTo(sql`(r.created_at AT TIME ZONE 'Asia/Kathmandu')::date`, filter.to)}
      ${filter.warehouseId?.length ? sql`AND r.warehouse_id = ANY(${uuidArray(filter.warehouseId)})` : sql``}
    ORDER BY r.created_at DESC, r.id DESC ${pageSql(page)}`);
  const { rows, total } = pagedRows(result.rows, page);
  const ids = rows.map((row) => row.id);
  const lineTotals = ids.length
    ? (
        await tx.execute<{
          stock_return_id: string;
          quantity: string;
          value_npr: string | null;
          billed_npr: string | null;
          unbilled_npr: string | null;
        }>(sql`SELECT stock_return_id,
        sum(quantity)::text AS quantity, sum(value_npr)::text AS value_npr,
        sum(billed_value_npr)::text AS billed_npr, sum(unbilled_value_npr)::text AS unbilled_npr
      FROM app.stock_return_lines WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
        AND stock_return_id = ANY(${uuidArray(ids)}) GROUP BY stock_return_id`)
      ).rows
    : [];
  const byReturn = new Map(lineTotals.map((line) => [line.stock_return_id, line]));
  return outputPage(
    rows.map((row) => {
      const lines = byReturn.get(row.id);
      return {
        number: row.number ?? 'Draft',
        numberHref: `/inventory/returns/${row.id}`,
        kind: row.kind === 'customer' ? 'From customer' : 'To vendor',
        party: row.customer_name ?? row.vendor_name,
        source: row.delivery_number ?? row.purchase_number,
        status: statusText(row.status),
        date: row.date,
        quantity: quantity(lines?.quantity ?? 0),
        valueNpr: money(lines?.value_npr),
        billedNpr: money(lines?.billed_npr),
        unbilledNpr: money(lines?.unbilled_npr),
      };
    }),
    total,
    page,
  );
}

async function warranty(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
  today: string,
): Promise<ReportRead> {
  const days = filter.withinDays ?? WARRANTY_DEFAULT_DAYS;
  const result = await tx.execute<{
    id: string;
    serial_no: string;
    item_id: string;
    item_code: string;
    item_name: string;
    customer_name: string | null;
    warranty: string;
    ends_on: string;
    days_left: string;
    total_count: string;
  }>(sql`WITH ending AS (
      SELECT s.id, s.serial_no, s.item_id, i.code AS item_code, i.name AS item_name, c.legal_name AS customer_name,
        'Customer'::text AS warranty, s.customer_warranty_until AS ends_on
      FROM app.stock_serials s INNER JOIN app.catalog_items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
      LEFT JOIN app.customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_party_id
      WHERE ${scopeWhere('s', scope)} AND s.status = 'delivered' AND s.customer_warranty_until BETWEEN ${today}::date AND (${today}::date + ${days}::int)
        ${filter.itemId ? sql`AND s.item_id = ${filter.itemId}` : sql``} ${idFilter(sql`i.category_id`, filter.categoryId)}
      UNION ALL
      SELECT s.id, s.serial_no, s.item_id, i.code, i.name, NULL::text AS customer_name,
        'Vendor'::text AS warranty, s.vendor_warranty_until AS ends_on
      FROM app.stock_serials s INNER JOIN app.catalog_items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
      WHERE ${scopeWhere('s', scope)} AND s.status = 'delivered' AND s.vendor_warranty_until BETWEEN ${today}::date AND (${today}::date + ${days}::int)
        ${filter.itemId ? sql`AND s.item_id = ${filter.itemId}` : sql``} ${idFilter(sql`i.category_id`, filter.categoryId)}
    )
    SELECT e.id, e.serial_no, e.item_id, e.item_code, e.item_name, e.customer_name, e.warranty,
      e.ends_on::text AS ends_on, (e.ends_on - ${today}::date)::text AS days_left, count(*) OVER()::text AS total_count
    FROM ending e ORDER BY e.ends_on, lower(e.serial_no), e.id ${pageSql(page)}`);
  const { rows, total } = pagedRows(result.rows, page);
  return outputPage(
    rows.map((row) => ({
      serialNo: row.serial_no,
      serialNoHref: `/inventory/serials/${row.id}`,
      item: row.item_code,
      itemName: row.item_name,
      customer: row.customer_name,
      warranty: row.warranty,
      endsOn: row.ends_on,
      daysLeft: row.days_left,
    })),
    total,
    page,
  );
}

async function counts(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const result = await tx.execute<{
    id: string;
    number: string | null;
    status: string;
    submitted_on: string | null;
    warehouse_code: string;
    total_count: string;
  }>(sql`SELECT c.id, c.number, c.status, (c.submitted_at AT TIME ZONE 'Asia/Kathmandu')::date::text AS submitted_on, w.code AS warehouse_code,
      count(*) OVER()::text AS total_count
    FROM app.stock_counts c INNER JOIN app.warehouses w
      ON w.tenant_id = c.tenant_id AND w.organization_id = c.organization_id AND w.id = c.warehouse_id
    WHERE ${scopeWhere('c', scope)}
      ${dateFrom(sql`(c.created_at AT TIME ZONE 'Asia/Kathmandu')::date`, filter.from)}
      ${dateTo(sql`(c.created_at AT TIME ZONE 'Asia/Kathmandu')::date`, filter.to)}
      ${filter.warehouseId?.length ? sql`AND c.warehouse_id = ANY(${uuidArray(filter.warehouseId)})` : sql``}
    ORDER BY c.created_at DESC, c.id DESC ${pageSql(page)}`);
  const { rows, total } = pagedRows(result.rows, page);
  const ids = rows.map((row) => row.id);
  const lineTotals = ids.length
    ? (
        await tx.execute<{
          stock_count_id: string;
          lines: string;
          variance_quantity: string | null;
          variance_npr: string | null;
          system_quantity: string | null;
        }>(sql`SELECT stock_count_id, count(*)::text AS lines,
        sum(abs(variance_quantity))::text AS variance_quantity, sum(variance_value_npr)::text AS variance_npr,
        sum(system_quantity)::text AS system_quantity
      FROM app.stock_count_lines WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
        AND stock_count_id = ANY(${uuidArray(ids)}) GROUP BY stock_count_id`)
      ).rows
    : [];
  const byCount = new Map(lineTotals.map((line) => [line.stock_count_id, line]));
  return outputPage(
    rows.map((row) => {
      const sums = byCount.get(row.id);
      const variance = sums?.variance_quantity ?? null;
      return {
        number: row.number ?? 'Draft',
        numberHref: `/inventory/counts/${row.id}`,
        warehouse: row.warehouse_code,
        status: statusText(row.status),
        submittedOn: row.submitted_on,
        lines: quantity(sums?.lines ?? 0),
        varianceQuantity: variance === null ? null : quantity(variance),
        varianceNpr: money(sums?.variance_npr),
        variancePercent: variance === null ? null : percent1(variance, sums?.system_quantity ?? 0),
      };
    }),
    total,
    page,
  );
}

async function reorder(
  tx: DbTransaction,
  scope: TxScope,
  filter: ReportFilter,
  page: ReportPage | null,
): Promise<ReportRead> {
  const result = await tx.execute<{
    id: string;
    item_id: string;
    item_code: string;
    item_name: string;
    warehouse_code: string;
    available: string;
    min_quantity: string;
    reorder_quantity: string;
    vendor_name: string | null;
    alert_since: string | null;
    total_count: string;
  }>(sql`SELECT r.id, r.item_id, i.code AS item_code, i.name AS item_name, w.code AS warehouse_code,
      COALESCE((SELECT sum(b.quantity - b.reserved)::text FROM app.stock_balances b
        INNER JOIN app.warehouse_locations l ON l.tenant_id = b.tenant_id AND l.organization_id = b.organization_id AND l.id = b.location_id
        WHERE b.tenant_id = r.tenant_id AND b.organization_id = r.organization_id AND b.item_id = r.item_id
          AND b.warehouse_id = r.warehouse_id AND l.kind = 'storage'), '0') AS available,
      r.min_quantity::text AS min_quantity, r.reorder_quantity::text AS reorder_quantity, v.legal_name AS vendor_name,
      (a.opened_at AT TIME ZONE 'Asia/Kathmandu')::date::text AS alert_since, count(*) OVER()::text AS total_count
    FROM app.stock_reorder_rules r INNER JOIN app.catalog_items i ON i.tenant_id = r.tenant_id AND i.id = r.item_id
    INNER JOIN app.warehouses w ON w.tenant_id = r.tenant_id AND w.organization_id = r.organization_id AND w.id = r.warehouse_id
    LEFT JOIN app.vendors v ON v.tenant_id = r.tenant_id AND v.id = r.preferred_vendor_id
    LEFT JOIN app.stock_reorder_alerts a ON a.tenant_id = r.tenant_id AND a.organization_id = r.organization_id
      AND a.rule_id = r.id AND a.resolved_at IS NULL
    WHERE ${scopeWhere('r', scope)} AND r.active = true
      ${filter.warehouseId?.length ? sql`AND r.warehouse_id = ANY(${uuidArray(filter.warehouseId)})` : sql``}
      ${filter.itemId ? sql`AND r.item_id = ${filter.itemId}` : sql``} ${idFilter(sql`i.category_id`, filter.categoryId)}
      AND COALESCE((SELECT sum(b.quantity - b.reserved) FROM app.stock_balances b
        INNER JOIN app.warehouse_locations l ON l.tenant_id = b.tenant_id AND l.organization_id = b.organization_id AND l.id = b.location_id
        WHERE b.tenant_id = r.tenant_id AND b.organization_id = r.organization_id AND b.item_id = r.item_id
          AND b.warehouse_id = r.warehouse_id AND l.kind = 'storage'), 0) <= r.min_quantity
    ORDER BY i.code, w.code, r.id ${pageSql(page)}`);
  const { rows, total } = pagedRows(result.rows, page);
  const itemIds = [...new Set(rows.map((row) => row.item_id))];
  const onOrder = await onOrderQuantities(tx, scope, itemIds);
  return outputPage(
    rows.map((row) => ({
      item: row.item_code,
      itemHref: `/inventory/items/${row.item_id}`,
      itemName: row.item_name,
      warehouse: row.warehouse_code,
      available: quantityText(row.available),
      minQuantity: quantityText(row.min_quantity),
      reorderQuantity: quantityText(row.reorder_quantity),
      onOrder: quantityText(onOrder.get(row.item_id) ?? '0'),
      vendor: row.vendor_name,
      alertSince: row.alert_since,
    })),
    total,
    page,
  );
}

export async function readInventoryReport(
  tx: DbTransaction,
  scope: TxScope,
  name: InventoryReportName,
  filter: ReportFilter,
  page: ReportPage | null,
  today: string,
): Promise<ReportRead> {
  switch (name) {
    case 'valuation':
      return valuation(tx, scope, filter, page, today);
    case 'movements':
      return movements(tx, scope, filter, page);
    case 'serials':
      return serials(tx, scope, filter, page);
    case 'batches':
      return batches(tx, scope, filter, page);
    case 'deliveries':
      return deliveries(tx, scope, filter, page);
    case 'returns':
      return returns(tx, scope, filter, page);
    case 'warranty':
      return warranty(tx, scope, filter, page, today);
    case 'counts':
      return counts(tx, scope, filter, page);
    case 'reorder':
      return reorder(tx, scope, filter, page);
  }
}

async function count(tx: DbTransaction, query: SQL): Promise<number> {
  const result = await tx.execute<{ count: number }>(query);
  return int(result.rows[0]?.count);
}

export async function readStoreDeskCounts(
  tx: DbTransaction,
  scope: TxScope,
  today: string,
): Promise<
  Omit<StoreDeskView, 'deliveriesHeld'> & {
    reservedSalesOrders: { salesOrderId: string; orders: number }[];
  }
> {
  const receiptsToConfirm = await count(
    tx,
    sql`SELECT count(*)::int AS count FROM app.receipts
    WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND kind = 'goods' AND status = 'draft'`,
  );
  const deliveriesToDispatchToday = await count(
    tx,
    sql`SELECT count(*)::int AS count FROM app.delivery_orders
    WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND status = 'reserved' AND planned_on <= ${today}::date`,
  );
  const itemsBelowReorder = await count(
    tx,
    sql`SELECT count(*)::int AS count FROM app.stock_reorder_alerts a
    INNER JOIN app.stock_reorder_rules r ON r.tenant_id = a.tenant_id AND r.organization_id = a.organization_id AND r.id = a.rule_id
    WHERE a.tenant_id = ${scope.tenantId} AND a.organization_id = ${scope.organizationId}
      AND a.resolved_at IS NULL AND r.active = true`,
  );
  const countsDue = await count(
    tx,
    sql`SELECT count(*)::int AS count FROM app.stock_counts
    WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId} AND status IN ('draft', 'counting')`,
  );
  const reserved = await tx.execute<{
    sales_order_id: string;
    orders: number;
  }>(sql`SELECT sales_order_id, count(*)::int AS orders
    FROM app.delivery_orders WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
      AND status = 'reserved' GROUP BY sales_order_id
    ORDER BY min(planned_on) ASC NULLS LAST, sales_order_id LIMIT 100`);
  return {
    receiptsToConfirm,
    deliveriesToDispatchToday,
    itemsBelowReorder,
    countsDue,
    reservedSalesOrders: reserved.rows.map((row) => ({
      salesOrderId: row.sales_order_id,
      orders: int(row.orders),
    })),
  };
}
