// People lane (P7): people-documents.ts. Filled by H07; tables in plan names/people/tables.md section 3.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { documents } from './documents.js';
import { users } from './identity.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const EMPLOYEE_DOCUMENT_VISIBILITIES = ['shared_with_employee', 'hr_only'] as const;
export const EMPLOYEE_DOCUMENT_RETENTION_CLASSES = [
  'employment_file',
  'medical',
  'identity',
] as const;
export const EMPLOYEE_DOCUMENT_TYPE_STATUSES = ['active', 'retired'] as const;
export const EMPLOYEE_DOCUMENT_STATUSES = ['active', 'superseded', 'removed'] as const;

export const employeeDocumentTypes = appSchema.table(
  'employee_document_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    defaultVisibility: text('default_visibility', { enum: EMPLOYEE_DOCUMENT_VISIBILITIES })
      .notNull()
      .default('hr_only'),
    tracksExpiry: boolean('tracks_expiry').notNull().default(false),
    retentionClass: text('retention_class', { enum: EMPLOYEE_DOCUMENT_RETENTION_CLASSES })
      .notNull()
      .default('employment_file'),
    status: text('status', { enum: EMPLOYEE_DOCUMENT_TYPE_STATUSES }).notNull().default('active'),
    isDefault: boolean('is_default').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('employee_document_types_tenant_id_unique').on(t.tenantId, t.id),
    unique('employee_document_types_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'employee_document_types_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    uniqueIndex('employee_document_types_tenant_org_active_name_unique')
      .on(t.tenantId, t.organizationId, sql`lower(btrim(${t.name}))`)
      .where(sql`${t.status} = 'active'`),
    check(
      'employee_document_types_default_visibility_check',
      sql`${t.defaultVisibility} in ('shared_with_employee', 'hr_only')`,
    ),
    check(
      'employee_document_types_retention_class_check',
      sql`${t.retentionClass} in ('employment_file', 'medical', 'identity')`,
    ),
    check('employee_document_types_status_check', sql`${t.status} in ('active', 'retired')`),
    check('employee_document_types_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 120`),
    check('employee_document_types_version_check', sql`${t.version} >= 1`),
  ],
);

export const employeeDocuments = appSchema.table(
  'employee_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    documentId: uuid('document_id').notNull(),
    docTypeId: uuid('doc_type_id').notNull(),
    visibility: text('visibility', { enum: EMPLOYEE_DOCUMENT_VISIBILITIES }).notNull(),
    issuedOn: date('issued_on', { mode: 'string' }),
    expiresOn: date('expires_on', { mode: 'string' }),
    status: text('status', { enum: EMPLOYEE_DOCUMENT_STATUSES }).notNull().default('active'),
    addedBy: uuid('added_by').notNull(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    expiryNotifiedAt: timestamp('expiry_notified_at', { withTimezone: true }),
    bytesPurgedAt: timestamp('bytes_purged_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('employee_documents_tenant_id_unique').on(t.tenantId, t.id),
    unique('employee_documents_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('employee_documents_tenant_org_document_unique').on(
      t.tenantId,
      t.organizationId,
      t.documentId,
    ),
    foreignKey({
      name: 'employee_documents_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'employee_documents_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'employee_documents_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'employee_documents_doc_type_fk',
      columns: [t.tenantId, t.organizationId, t.docTypeId],
      foreignColumns: [
        employeeDocumentTypes.tenantId,
        employeeDocumentTypes.organizationId,
        employeeDocumentTypes.id,
      ],
    }),
    foreignKey({
      name: 'employee_documents_added_by_user_fk',
      columns: [t.tenantId, t.addedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('employee_documents_tenant_org_employee_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.status,
    ),
    index('employee_documents_tenant_org_expires_idx')
      .on(t.tenantId, t.organizationId, t.expiresOn)
      .where(sql`${t.status} = 'active' AND ${t.expiresOn} IS NOT NULL`),
    check(
      'employee_documents_visibility_check',
      sql`${t.visibility} in ('shared_with_employee', 'hr_only')`,
    ),
    check(
      'employee_documents_status_check',
      sql`${t.status} in ('active', 'superseded', 'removed')`,
    ),
    check(
      'employee_documents_removed_at_check',
      sql`(${t.status} = 'removed') = (${t.removedAt} IS NOT NULL)`,
    ),
    check(
      'employee_documents_dates_check',
      sql`${t.expiresOn} IS NULL OR ${t.issuedOn} IS NULL OR ${t.expiresOn} >= ${t.issuedOn}`,
    ),
    check('employee_documents_version_check', sql`${t.version} >= 1`),
  ],
);
