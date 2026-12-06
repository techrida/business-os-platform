// Drizzle table for migration 0865_document_templates: the template library of quotation and contract documents
// (unit C11). The SQL migration is the source of truth; this file only types the queries, so keep the two in step
// (document-templates-schema.test.ts compares them). Entity-owned. Not modelled here: the guard trigger.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const DOCUMENT_TEMPLATE_TYPES = ['quotation', 'contract'] as const;
/** draft -> published -> retired. A published or retired row is frozen except its status and default flag. */
export const DOCUMENT_TEMPLATE_STATUSES = ['draft', 'published', 'retired'] as const;

export const documentTemplates = appSchema.table(
  'document_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    documentType: text('document_type', { enum: DOCUMENT_TEMPLATE_TYPES }).notNull(),
    /** Set exactly for a contract template. */
    contractType: text('contract_type'),
    name: text('name').notNull(),
    status: text('status', { enum: DOCUMENT_TEMPLATE_STATUSES }).notNull().default('draft'),
    layout: text('layout').notNull(),
    /** The TemplateBlock array of @bos/contracts. */
    blocks: jsonb('blocks')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The TemplateSignatureBlock of @bos/contracts. */
    signatureBlock: jsonb('signature_block')
      .notNull()
      .default(sql`'{}'::jsonb`),
    isDefault: boolean('is_default').notNull().default(false),
    copiedFromId: uuid('copied_from_id'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publishedBy: uuid('published_by'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    wordingConfirmedAt: timestamp('wording_confirmed_at', { withTimezone: true }),
    wordingConfirmedBy: uuid('wording_confirmed_by'),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('document_templates_tenant_id_unique').on(t.tenantId, t.id),
    unique('document_templates_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'document_templates_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'document_templates_copied_from_fk',
      columns: [t.tenantId, t.organizationId, t.copiedFromId],
      foreignColumns: [t.tenantId, t.organizationId, t.id],
    }),
    foreignKey({
      name: 'document_templates_published_by_fk',
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'document_templates_wording_confirmed_by_fk',
      columns: [t.tenantId, t.wordingConfirmedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'document_templates_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'document_templates_document_type_check',
      sql`${t.documentType} IN ('quotation', 'contract')`,
    ),
    check(
      'document_templates_contract_type_check',
      sql`(${t.documentType} = 'contract') = (${t.contractType} IS NOT NULL)`,
    ),
    check(
      'document_templates_contract_type_value_check',
      sql`${t.contractType} IS NULL OR ${t.contractType} IN ('fixed_price', 'time_material', 'retainer_amc', 'subscription', 'hardware_sale', 'nda', 'sla', 'partnership')`,
    ),
    check(
      'document_templates_name_check',
      sql`btrim(${t.name}) <> '' AND length(${t.name}) <= 120`,
    ),
    check('document_templates_status_check', sql`${t.status} IN ('draft', 'published', 'retired')`),
    check(
      'document_templates_layout_check',
      sql`${t.layout} IN ('banded', 'duo-cards', 'ledger', 'side-labels', 'tinted')`,
    ),
    check(
      'document_templates_published_check',
      sql`(${t.status} <> 'draft') = (${t.publishedAt} IS NOT NULL)`,
    ),
    check(
      'document_templates_retired_check',
      sql`(${t.status} = 'retired') = (${t.retiredAt} IS NOT NULL)`,
    ),
    check('document_templates_default_check', sql`NOT ${t.isDefault} OR ${t.status} = 'published'`),
    check(
      'document_templates_wording_confirmed_check',
      sql`(${t.wordingConfirmedAt} IS NULL) = (${t.wordingConfirmedBy} IS NULL)`,
    ),
    check('document_templates_version_check', sql`${t.version} >= 1`),
    uniqueIndex('document_templates_one_default_quotation_idx')
      .on(t.tenantId, t.organizationId)
      .where(sql`${t.isDefault} AND ${t.documentType} = 'quotation'`),
    uniqueIndex('document_templates_one_default_contract_idx')
      .on(t.tenantId, t.organizationId, t.contractType)
      .where(sql`${t.isDefault} AND ${t.documentType} = 'contract'`),
    index('document_templates_tenant_org_type_status_idx').on(
      t.tenantId,
      t.organizationId,
      t.documentType,
      t.status,
    ),
  ],
);
