// Files shared with the vendors invited to an RFQ (unit S03, migration 0725). The file is a kernel document of owner
// type `rfq` or `purchase_request` (a request file marked "Share with vendors").
import {
  foreignKey,
  type PgTableExtraConfigValue,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { documents } from './documents.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';
import { rfqs } from './procurement.js';

export const rfqAttachments = appSchema.table(
  'rfq_attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    rfqId: uuid('rfq_id').notNull(),
    documentId: uuid('document_id').notNull(),
    addedBy: uuid('added_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique('rfq_attachments_tenant_id_unique').on(t.tenantId, t.id),
    unique('rfq_attachments_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('rfq_attachments_tenant_rfq_document_unique').on(t.tenantId, t.rfqId, t.documentId),
    foreignKey({
      name: 'rfq_attachments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'rfq_attachments_rfq_fk',
      columns: [t.tenantId, t.organizationId, t.rfqId],
      foreignColumns: [rfqs.tenantId, rfqs.organizationId, rfqs.id],
    }),
    foreignKey({
      name: 'rfq_attachments_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'rfq_attachments_added_by_fk',
      columns: [t.tenantId, t.addedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);
