// Files attached to a purchase request (unit S01, migration 0700). The file is a kernel document with owner type
// `purchase_request`; this row holds the two marks the requester sets. Emergency evidence is never shared with
// vendors (purchase_request_attachments_emergency_share_check).
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { documents } from './documents.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { purchaseRequests } from './procurement.js';

export const PR_ATTACHMENT_KINDS = ['specification', 'emergency_evidence', 'other'] as const;

export const purchaseRequestAttachments = appSchema.table(
  'purchase_request_attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    purchaseRequestId: uuid('purchase_request_id').notNull(),
    documentId: uuid('document_id').notNull(),
    kind: text('kind', { enum: PR_ATTACHMENT_KINDS }).notNull().default('other'),
    shareWithVendors: boolean('share_with_vendors').notNull().default(false),
    addedBy: uuid('added_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique('purchase_request_attachments_tenant_id_unique').on(t.tenantId, t.id),
    unique('purchase_request_attachments_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    unique('purchase_request_attachments_tenant_pr_document_unique').on(
      t.tenantId,
      t.purchaseRequestId,
      t.documentId,
    ),
    foreignKey({
      name: 'purchase_request_attachments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'purchase_request_attachments_purchase_request_fk',
      columns: [t.tenantId, t.organizationId, t.purchaseRequestId],
      foreignColumns: [
        purchaseRequests.tenantId,
        purchaseRequests.organizationId,
        purchaseRequests.id,
      ],
    }),
    foreignKey({
      name: 'purchase_request_attachments_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'purchase_request_attachments_added_by_fk',
      columns: [t.tenantId, t.addedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'purchase_request_attachments_kind_check',
      sql`${t.kind} in ('specification', 'emergency_evidence', 'other')`,
    ),
    check(
      'purchase_request_attachments_emergency_share_check',
      sql`${t.kind} <> 'emergency_evidence' OR ${t.shareWithVendors} = false`,
    ),
  ],
);
