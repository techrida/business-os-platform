// Filled by unit C16 (names/commercial/tables.md section 3.7 to 3.9). Created empty by C00 so that unit adds no index line.

import { sql } from 'drizzle-orm';
import {
  check,
  customType,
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

import { contractVersions } from './contracts.js';
import { documents } from './documents.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const CONTRACT_SIGNATURE_REQUEST_STATUSES = [
  'sent',
  'partially_signed',
  'completed',
  'declined',
  'expired',
  'voided',
] as const;
export const CONTRACT_SIGNATURE_OPEN_STATUSES = ['sent', 'partially_signed'] as const;
export const CONTRACT_SIGNER_PARTIES = ['customer', 'company'] as const;
export const CONTRACT_SIGNER_STATUSES = ['pending', 'signed', 'declined'] as const;
export const CONTRACT_SIGNATURE_METHODS = ['typed', 'drawn'] as const;
export const CONTRACT_SIGNATURE_EVENT_KINDS = [
  'created',
  'sent',
  'viewed',
  'code_sent',
  'signed',
  'declined',
  'reminded',
  'expired',
  'voided',
  'completed',
  'provider_event',
] as const;

export const contractSignatureRequests = appSchema.table(
  'contract_signature_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    contractVersionId: uuid('contract_version_id').notNull(),
    provider: text('provider', { enum: ['in_app'] })
      .notNull()
      .default('in_app'),
    status: text('status', { enum: CONTRACT_SIGNATURE_REQUEST_STATUSES }).notNull().default('sent'),
    documentSha256: bytea('document_sha256').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    sentBy: uuid('sent_by').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
    remindedAt: timestamp('reminded_at', { withTimezone: true }),
    completedDocumentId: uuid('completed_document_id'),
    completedSha256: bytea('completed_sha256'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    /** Set when a drawn signature failed its scan, so the executed copy is never made (R-19). */
    copyBlockedAt: timestamp('copy_blocked_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    voidedBy: uuid('voided_by'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('contract_signature_requests_tenant_id_unique').on(t.tenantId, t.id),
    unique('contract_signature_requests_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    foreignKey({
      name: 'contract_signature_requests_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'contract_signature_requests_version_fk',
      columns: [t.tenantId, t.organizationId, t.contractVersionId],
      foreignColumns: [
        contractVersions.tenantId,
        contractVersions.organizationId,
        contractVersions.id,
      ],
    }),
    foreignKey({
      name: 'contract_signature_requests_sent_by_fk',
      columns: [t.tenantId, t.sentBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'contract_signature_requests_completed_document_fk',
      columns: [t.tenantId, t.organizationId, t.completedDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'contract_signature_requests_voided_by_fk',
      columns: [t.tenantId, t.voidedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('contract_signature_requests_provider_check', sql`${t.provider} IN ('in_app')`),
    check(
      'contract_signature_requests_status_check',
      sql`${t.status} IN ('sent', 'partially_signed', 'completed', 'declined', 'expired', 'voided')`,
    ),
    check(
      'contract_signature_requests_completed_check',
      sql`(${t.status} = 'completed') = (${t.completedAt} IS NOT NULL)`,
    ),
    check(
      'contract_signature_requests_copy_blocked_check',
      sql`${t.copyBlockedAt} IS NULL OR (${t.status} = 'completed' AND ${t.completedDocumentId} IS NULL)`,
    ),
    check(
      'contract_signature_requests_voided_check',
      sql`(${t.status} = 'voided') = (${t.voidReason} IS NOT NULL AND ${t.voidedBy} IS NOT NULL AND ${t.voidedAt} IS NOT NULL)`,
    ),
    check('contract_signature_requests_version_check', sql`${t.version} >= 1`),
    uniqueIndex('contract_signature_requests_one_open_idx')
      .on(t.tenantId, t.organizationId, t.contractVersionId)
      .where(sql`${t.status} IN ('sent', 'partially_signed')`),
    index('contract_signature_requests_open_expires_idx')
      .on(t.expiresAt)
      .where(sql`${t.status} IN ('sent', 'partially_signed')`),
  ],
);

export const contractSigners = appSchema.table(
  'contract_signers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    requestId: uuid('request_id').notNull(),
    seq: integer('seq').notNull(),
    party: text('party', { enum: CONTRACT_SIGNER_PARTIES }).notNull(),
    userId: uuid('user_id').notNull(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    title: text('title'),
    status: text('status', { enum: CONTRACT_SIGNER_STATUSES }).notNull().default('pending'),
    method: text('method', { enum: CONTRACT_SIGNATURE_METHODS }),
    typedName: text('typed_name'),
    signatureDocumentId: uuid('signature_document_id'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    declineReason: text('decline_reason'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    authTime: timestamp('auth_time', { withTimezone: true }),
    consentTextVersion: text('consent_text_version'),
    codeHash: bytea('code_hash'),
    codeSentAt: timestamp('code_sent_at', { withTimezone: true }),
    codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }),
    codeAttempts: integer('code_attempts').notNull().default(0),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('contract_signers_tenant_id_unique').on(t.tenantId, t.id),
    unique('contract_signers_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('contract_signers_tenant_org_request_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.requestId,
      t.seq,
    ),
    unique('contract_signers_tenant_org_request_user_unique').on(
      t.tenantId,
      t.organizationId,
      t.requestId,
      t.userId,
    ),
    foreignKey({
      name: 'contract_signers_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'contract_signers_request_fk',
      columns: [t.tenantId, t.organizationId, t.requestId],
      foreignColumns: [
        contractSignatureRequests.tenantId,
        contractSignatureRequests.organizationId,
        contractSignatureRequests.id,
      ],
    }),
    foreignKey({
      name: 'contract_signers_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'contract_signers_signature_document_fk',
      columns: [t.tenantId, t.organizationId, t.signatureDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    check('contract_signers_seq_check', sql`${t.seq} >= 1`),
    check('contract_signers_party_check', sql`${t.party} IN ('customer', 'company')`),
    check('contract_signers_status_check', sql`${t.status} IN ('pending', 'signed', 'declined')`),
    check('contract_signers_method_check', sql`${t.method} IN ('typed', 'drawn')`),
    check(
      'contract_signers_signed_check',
      sql`(${t.status} = 'signed') = (${t.signedAt} IS NOT NULL AND ${t.method} IS NOT NULL)`,
    ),
    check(
      'contract_signers_method_value_check',
      sql`${t.method} IS NULL OR (${t.method} = 'typed' AND ${t.typedName} IS NOT NULL) OR (${t.method} = 'drawn' AND ${t.signatureDocumentId} IS NOT NULL)`,
    ),
    check(
      'contract_signers_declined_check',
      sql`(${t.status} = 'declined') = (${t.declineReason} IS NOT NULL)`,
    ),
    check('contract_signers_code_attempts_check', sql`${t.codeAttempts} >= 0`),
    check('contract_signers_version_check', sql`${t.version} >= 1`),
  ],
);

export const contractSignatureEvents = appSchema.table(
  'contract_signature_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    requestId: uuid('request_id').notNull(),
    signerId: uuid('signer_id'),
    kind: text('kind', { enum: CONTRACT_SIGNATURE_EVENT_KINDS }).notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    actorKind: text('actor_kind', { enum: ['user', 'system'] }).notNull(),
    actorId: text('actor_id').notNull(),
    ip: text('ip'),
    payload: jsonb('payload')
      .$type<Record<string, string | number | boolean | null>>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('contract_signature_events_tenant_id_unique').on(t.tenantId, t.id),
    unique('contract_signature_events_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'contract_signature_events_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'contract_signature_events_request_fk',
      columns: [t.tenantId, t.organizationId, t.requestId],
      foreignColumns: [
        contractSignatureRequests.tenantId,
        contractSignatureRequests.organizationId,
        contractSignatureRequests.id,
      ],
    }),
    foreignKey({
      name: 'contract_signature_events_signer_fk',
      columns: [t.tenantId, t.organizationId, t.signerId],
      foreignColumns: [
        contractSigners.tenantId,
        contractSigners.organizationId,
        contractSigners.id,
      ],
    }),
    check(
      'contract_signature_events_kind_check',
      sql`${t.kind} IN ('created', 'sent', 'viewed', 'code_sent', 'signed', 'declined', 'reminded', 'expired', 'voided', 'completed', 'provider_event')`,
    ),
    check('contract_signature_events_actor_kind_check', sql`${t.actorKind} IN ('user', 'system')`),
    index('contract_signature_events_request_at_idx').on(
      t.tenantId,
      t.organizationId,
      t.requestId,
      t.at,
    ),
  ],
);
