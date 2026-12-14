// Batch rows of a goods receipt line (P7 unit S26, migration 0786). The rows of one line add up to its quantity; the
// receipts service checks that, the table checks each row.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  numeric,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { appSchema, organizations, tenants } from './platform.js';
import { receiptLines } from './procurement-orders.js';

export const receiptLineBatches = appSchema.table(
  'receipt_line_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    receiptLineId: uuid('receipt_line_id').notNull(),
    batchNo: text('batch_no').notNull(),
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    expiryOn: date('expiry_on', { mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'receipt_line_batches_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('receipt_line_batches_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('receipt_line_batches_tenant_line_batch_unique').on(
      t.tenantId,
      t.receiptLineId,
      t.batchNo,
    ),
    foreignKey({
      name: 'receipt_line_batches_receipt_line_fk',
      columns: [t.tenantId, t.organizationId, t.receiptLineId],
      foreignColumns: [receiptLines.tenantId, receiptLines.organizationId, receiptLines.id],
    }),
    check('receipt_line_batches_quantity_check', sql`${t.quantity} > 0`),
    check(
      'receipt_line_batches_batch_no_check',
      sql`${t.batchNo} = btrim(${t.batchNo}) AND length(${t.batchNo}) BETWEEN 1 AND 100`,
    ),
  ],
);
