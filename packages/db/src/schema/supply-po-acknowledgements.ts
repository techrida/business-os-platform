// The vendor's answer to one purchase order version (0745, unit S07). Append-only: the trigger
// purchase_order_acknowledgements_append_only refuses UPDATE and DELETE.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  integer,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { documents } from './documents.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { purchaseOrderVersions } from './procurement-orders.js';

export const PO_ACKNOWLEDGEMENT_DECISIONS = ['acknowledged', 'cannot_fulfil'] as const;

export const purchaseOrderAcknowledgements = appSchema.table(
  'purchase_order_acknowledgements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    purchaseOrderId: uuid('purchase_order_id').notNull(),
    versionNo: integer('version_no').notNull(),
    decision: text('decision', { enum: PO_ACKNOWLEDGEMENT_DECISIONS }).notNull(),
    promisedOn: date('promised_on', { mode: 'string' }),
    note: text('note'),
    /** The vendor portal user who answered; null when staff recorded it. */
    acknowledgedByUserId: uuid('acknowledged_by_user_id'),
    /** The staff member who recorded the vendor's answer; null when the vendor answered. */
    recordedByStaffId: uuid('recorded_by_staff_id'),
    /** Proof of a staff-recorded answer; document owner type purchase_order_acknowledgement. */
    evidenceDocumentId: uuid('evidence_document_id'),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('purchase_order_acknowledgements_tenant_id_unique').on(t.tenantId, t.id),
    unique('purchase_order_acknowledgements_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    unique('purchase_order_acknowledgements_tenant_org_po_version_unique').on(
      t.tenantId,
      t.organizationId,
      t.purchaseOrderId,
      t.versionNo,
    ),
    foreignKey({
      name: 'purchase_order_acknowledgements_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'purchase_order_acknowledgements_version_fk',
      columns: [t.tenantId, t.organizationId, t.purchaseOrderId, t.versionNo],
      foreignColumns: [
        purchaseOrderVersions.tenantId,
        purchaseOrderVersions.organizationId,
        purchaseOrderVersions.purchaseOrderId,
        purchaseOrderVersions.version,
      ],
    }),
    foreignKey({
      name: 'purchase_order_acknowledgements_user_fk',
      columns: [t.tenantId, t.acknowledgedByUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'purchase_order_acknowledgements_staff_fk',
      columns: [t.tenantId, t.recordedByStaffId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'purchase_order_acknowledgements_evidence_fk',
      columns: [t.tenantId, t.organizationId, t.evidenceDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    check(
      'purchase_order_acknowledgements_decision_check',
      sql`${t.decision} in ('acknowledged', 'cannot_fulfil')`,
    ),
    check(
      'purchase_order_acknowledgements_actor_check',
      sql`(${t.acknowledgedByUserId} IS NULL) <> (${t.recordedByStaffId} IS NULL)`,
    ),
    check(
      'purchase_order_acknowledgements_staff_evidence_check',
      sql`${t.recordedByStaffId} IS NULL OR ${t.evidenceDocumentId} IS NOT NULL`,
    ),
    check(
      'purchase_order_acknowledgements_note_check',
      sql`${t.decision} <> 'cannot_fulfil' OR (${t.note} IS NOT NULL AND btrim(${t.note}) <> '')`,
    ),
  ],
);
