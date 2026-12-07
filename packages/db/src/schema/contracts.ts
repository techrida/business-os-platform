// app.contracts and app.contract_versions (P7 C14, migration 0925). The guard trigger, the generated party kind and the
// partial unique indexes match 0925; contracts_current_version_fk is deferrable in SQL.
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { approvalRequests } from './approvals.js';
import { customerContacts, customers } from './crm.js';
import { documentTemplates } from './document-templates.js';
import { documents } from './documents.js';
import { departments, users } from './identity.js';
import { appSchema, organizations, parties, tenants } from './platform.js';
import { projects } from './projects.js';
import { quotations, quotationVersions } from './quotations.js';
import { salesOrders } from './sales.js';

/** Postgres bytea as a Node Buffer (drizzle-orm 0.45 has no built-in bytea column; copy of quotations.ts). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const CONTRACT_TYPES = [
  'fixed_price',
  'time_material',
  'retainer_amc',
  'subscription',
  'hardware_sale',
  'nda',
  'sla',
  'partnership',
] as const;
export const CONTRACT_STATUSES = ['draft', 'active', 'expired', 'terminated', 'cancelled'] as const;
export const CONTRACT_VERSION_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'returned',
  'rejected',
  'out_for_signature',
  'signed',
  'declined',
  'expired',
  'superseded',
  'discarded',
] as const;
export const CONTRACT_RENDER_STATES = ['none', 'pending', 'rendered', 'failed'] as const;
export const CONTRACT_SIGNED_VIA = ['in_app', 'upload'] as const;

export const contracts = appSchema.table(
  'contracts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    number: text('number').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    fiscalYear: text('fiscal_year').notNull(),
    contractType: text('contract_type', { enum: CONTRACT_TYPES }).notNull(),
    customerPartyId: uuid('customer_party_id'),
    customerPartyKind: text('customer_party_kind').generatedAlwaysAs(sql`'customer'`),
    contactId: uuid('contact_id'),
    quotationId: uuid('quotation_id'),
    salesOrderId: uuid('sales_order_id'),
    projectId: uuid('project_id'),
    title: text('title').notNull(),
    status: text('status', { enum: CONTRACT_STATUSES }).notNull().default('draft'),
    currentVersionId: uuid('current_version_id'),
    effectiveFrom: date('effective_from', { mode: 'string' }),
    effectiveTo: date('effective_to', { mode: 'string' }),
    terminatedAt: timestamp('terminated_at', { withTimezone: true }),
    terminateReason: text('terminate_reason'),
    endNoticeSentAt: timestamp('end_notice_sent_at', { withTimezone: true }),
    ownerUserId: uuid('owner_user_id').notNull(),
    departmentId: uuid('department_id'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique('contracts_tenant_id_unique').on(t.tenantId, t.id),
    unique('contracts_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('contracts_tenant_org_number_unique').on(t.tenantId, t.organizationId, t.number),
    unique('contracts_tenant_org_fy_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.fiscalYear,
      t.seq,
    ),
    foreignKey({
      name: 'contracts_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'contracts_customer_party_fk',
      columns: [t.tenantId, t.customerPartyId, t.customerPartyKind],
      foreignColumns: [parties.tenantId, parties.id, parties.kind],
    }),
    foreignKey({
      name: 'contracts_customer_fk',
      columns: [t.tenantId, t.customerPartyId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'contracts_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [customerContacts.tenantId, customerContacts.id],
    }),
    foreignKey({
      name: 'contracts_quotation_fk',
      columns: [t.tenantId, t.organizationId, t.quotationId],
      foreignColumns: [quotations.tenantId, quotations.organizationId, quotations.id],
    }),
    foreignKey({
      name: 'contracts_sales_order_fk',
      columns: [t.tenantId, t.organizationId, t.salesOrderId],
      foreignColumns: [salesOrders.tenantId, salesOrders.organizationId, salesOrders.id],
    }),
    foreignKey({
      name: 'contracts_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'contracts_owner_user_fk',
      columns: [t.tenantId, t.ownerUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'contracts_department_fk',
      columns: [t.tenantId, t.organizationId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.organizationId, departments.id],
    }),
    foreignKey({
      name: 'contracts_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    // Added after contract_versions in the SQL (the two tables reference each other), DEFERRABLE INITIALLY DEFERRED there.
    foreignKey({
      name: 'contracts_current_version_fk',
      columns: [t.tenantId, t.organizationId, t.id, t.currentVersionId],
      foreignColumns: [
        contractVersions.tenantId,
        contractVersions.organizationId,
        contractVersions.contractId,
        contractVersions.id,
      ],
    }),
    check(
      'contracts_contract_type_check',
      sql`${t.contractType} in ('fixed_price', 'time_material', 'retainer_amc', 'subscription', 'hardware_sale', 'nda', 'sla', 'partnership')`,
    ),
    check('contracts_customer_check', sql`${t.customerPartyId} IS NOT NULL`),
    check('contracts_title_check', sql`btrim(${t.title}) <> '' AND length(${t.title}) <= 200`),
    check(
      'contracts_status_check',
      sql`${t.status} in ('draft', 'active', 'expired', 'terminated', 'cancelled')`,
    ),
    check(
      'contracts_effective_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveFrom} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check(
      'contracts_commercial_quotation_check',
      sql`${t.contractType} NOT IN ('fixed_price', 'time_material', 'retainer_amc', 'subscription', 'hardware_sale') OR ${t.quotationId} IS NOT NULL`,
    ),
    check(
      'contracts_terminated_check',
      sql`(${t.status} = 'terminated') = (${t.terminatedAt} IS NOT NULL AND ${t.terminateReason} IS NOT NULL)`,
    ),
    check(
      'contracts_fiscal_year_check',
      sql`${t.seq} >= 1 AND ${t.fiscalYear} ~ '^[0-9]{4}/[0-9]{2}$'`,
    ),
    check('contracts_version_check', sql`${t.version} >= 1`),
    uniqueIndex('contracts_one_live_per_quotation_idx')
      .on(t.tenantId, t.organizationId, t.quotationId)
      .where(sql`${t.quotationId} IS NOT NULL AND ${t.status} <> 'cancelled'`),
    index('contracts_tenant_customer_party_idx').on(t.tenantId, t.customerPartyId),
    index('contracts_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
  ],
);

export const contractVersions = appSchema.table(
  'contract_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    contractId: uuid('contract_id').notNull(),
    versionNo: integer('version_no').notNull(),
    status: text('status', { enum: CONTRACT_VERSION_STATUSES }).notNull().default('draft'),
    quotationVersionId: uuid('quotation_version_id'),
    templateId: uuid('template_id').notNull(),
    /** The TemplateSnapshot of @bos/contracts. */
    templateSnapshot: jsonb('template_snapshot').notNull(),
    /** ContractClause[] of @bos/contracts, in order. */
    clauses: jsonb('clauses')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** ContractMergedValues of @bos/contracts. */
    mergedValues: jsonb('merged_values')
      .notNull()
      .default(sql`'{}'::jsonb`),
    clausesEdited: boolean('clauses_edited').notNull().default(false),
    /** Remembers a title/effective-date edit even if a later clause-only save restores the template text. */
    mergedValuesEdited: boolean('merged_values_edited').notNull().default(false),
    submittedTitle: text('submitted_title'),
    submittedCustomerName: text('submitted_customer_name'),
    submittedIssuerName: text('submitted_issuer_name'),
    changeReason: text('change_reason'),
    currency: char('currency', { length: 3, enum: ['NPR', 'INR', 'USD'] }),
    amount: numeric('amount', { precision: 18, scale: 2 }),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }),
    contentSha256: bytea('content_sha256'),
    renderedDocumentId: uuid('rendered_document_id'),
    renderedSha256: bytea('rendered_sha256'),
    renderState: text('render_state', { enum: CONTRACT_RENDER_STATES }).notNull().default('none'),
    renderAttempts: integer('render_attempts').notNull().default(0),
    /** When the current render attempt claimed the version: that attempt's token, untouched by other updates. */
    renderClaimedAt: timestamp('render_claimed_at', { withTimezone: true }),
    approvalRequestId: uuid('approval_request_id'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    signedVia: text('signed_via', { enum: CONTRACT_SIGNED_VIA }),
    signedCopyDocumentId: uuid('signed_copy_document_id'),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique('contract_versions_tenant_id_unique').on(t.tenantId, t.id),
    unique('contract_versions_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('contract_versions_tenant_org_contract_version_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.contractId,
      t.versionNo,
    ),
    unique('contract_versions_tenant_org_contract_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.contractId,
      t.id,
    ),
    foreignKey({
      name: 'contract_versions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'contract_versions_contract_fk',
      columns: [t.tenantId, t.organizationId, t.contractId],
      foreignColumns: [contracts.tenantId, contracts.organizationId, contracts.id],
    }),
    foreignKey({
      name: 'contract_versions_quotation_version_fk',
      columns: [t.tenantId, t.organizationId, t.quotationVersionId],
      foreignColumns: [
        quotationVersions.tenantId,
        quotationVersions.organizationId,
        quotationVersions.id,
      ],
    }),
    foreignKey({
      name: 'contract_versions_template_fk',
      columns: [t.tenantId, t.organizationId, t.templateId],
      foreignColumns: [
        documentTemplates.tenantId,
        documentTemplates.organizationId,
        documentTemplates.id,
      ],
    }),
    foreignKey({
      name: 'contract_versions_rendered_document_fk',
      columns: [t.tenantId, t.organizationId, t.renderedDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'contract_versions_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'contract_versions_signed_copy_fk',
      columns: [t.tenantId, t.organizationId, t.signedCopyDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'contract_versions_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('contract_versions_version_no_check', sql`${t.versionNo} >= 1`),
    check(
      'contract_versions_status_check',
      sql`${t.status} in ('draft', 'pending_approval', 'approved', 'returned', 'rejected', 'out_for_signature', 'signed', 'declined', 'expired', 'superseded', 'discarded')`,
    ),
    check(
      'contract_versions_change_reason_check',
      sql`${t.versionNo} = 1 OR btrim(coalesce(${t.changeReason}, '')) <> ''`,
    ),
    check('contract_versions_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check(
      'contract_versions_render_state_check',
      sql`${t.renderState} in ('none', 'pending', 'rendered', 'failed')`,
    ),
    check('contract_versions_render_attempts_check', sql`${t.renderAttempts} >= 0`),
    check('contract_versions_signed_via_check', sql`${t.signedVia} in ('in_app', 'upload')`),
    check(
      'contract_versions_signed_check',
      sql`${t.status} <> 'signed' OR (${t.signedAt} IS NOT NULL AND ${t.signedVia} IS NOT NULL)`,
    ),
    check('contract_versions_version_check', sql`${t.version} >= 1`),
    uniqueIndex('contract_versions_one_live_idx')
      .on(t.tenantId, t.contractId)
      .where(
        sql`${t.status} IN ('draft', 'pending_approval', 'returned', 'approved', 'out_for_signature')`,
      ),
  ],
);
