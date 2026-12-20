// Platform tables (migrations 0000, 0013 and 0981). This file describes the tables to Drizzle so that queries are typed.
// The SQL that actually creates them is packages/db/migrations/0000_platform.sql, 0013_legal_entities.sql and
// 0981_party_unified_schema.sql, written by hand because it also holds things Drizzle cannot model (a trigger,
// the GRANT/REVOKE statements for the two roles). Keep the two in step: a change to a table is a new migration
// file, never an edit of an old one.
// ADR 0027: an organization is a legal entity; parties are organizations with roles; ZITADEL logins are idp_orgs.
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  foreignKey,
  index,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Business data. Entity-owned tables carry tenant_id and organization_id; tenant-scoped tables carry only
 * tenant_id (see check-tenancy.ts).
 */
export const appSchema = pgSchema('app');

/** Operational bookkeeping that is not business data (no tenancy columns needed). */
export const opsSchema = pgSchema('ops');

/**
 * One row per tenant (a company that runs Business OS). The only table in `app` allowed to lack
 * tenant_id / organization_id: it IS the tenant.
 */
export const tenants = appSchema.table('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The kinds of IdP org (a ZITADEL organization, see `idpOrgs`) the API puts in its request context.
 * Mirrors OrgKindSchema in @bos/contracts. ADR 0027: this is no longer a kind of `organizations` row.
 */
export const ORG_KINDS = ['staff', 'customer', 'vendor'] as const;

/**
 * The legal form of a party (0981). `individual` is gone: a sole trader is a `proprietor`. `foreign` means the
 * party is outside Nepal, which the database ties to `country <> 'NP'` (parties_foreign_country_check).
 */
export const PARTY_KINDS = ['company', 'proprietor', 'foreign'] as const;

/** The roles one organization may hold (app.party_roles). A party may hold several at once (OQ-2). */
export const PARTY_ROLES = ['customer', 'vendor', 'partner'] as const;

/** The roles that can be the counterparty of a document or a verification case. */
export const COUNTERPARTY_ROLES = ['customer', 'vendor'] as const;

/**
 * An organization inside a tenant is a LEGAL ENTITY (ADR 0027): it issues documents, keeps books and owns
 * number series. `organization_id` on a business table means this and nothing else. Customers and vendors are
 * `parties`; ZITADEL logins are `idpOrgs`. Several entities may share the one staff IdP org.
 *
 * `organizationId` always equals `id` (the row is its own organization). Storing it anyway keeps this table
 * shaped like every other business table, so scoped() and check-tenancy need no special case.
 * In SQL a BEFORE INSERT trigger fills it in when it is left out, and a CHECK keeps the two equal.
 */
export const organizations = appSchema.table(
  'organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    /** Short code, unique within the tenant (for example `TR`). The seed upserts on (tenant_id, code). */
    code: text('code').notNull(),
    name: text('name').notNull(),
    /** The registered name that goes on documents. PAN and VAT fields come with the P2 invoices. */
    legalName: text('legal_name').notNull(),
    /** The tenant's default entity: bootstrap memberships and portal users land here. At most one per tenant. */
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('organizations_self_check', sql`${t.organizationId} = ${t.id}`),
    index('organizations_tenant_id_idx').on(t.tenantId),
    unique('organizations_tenant_code_unique').on(t.tenantId, t.code),
    // PostgreSQL has no partial unique constraint, so this is a unique index: one default entity per tenant.
    uniqueIndex('organizations_tenant_default_unique')
      .on(t.tenantId)
      .where(sql`${t.isDefault}`),
    // Parent key for the composite FKs (tenant_id, organization_id) -> organizations (tenant_id, id), ADR 0027 section 8.
    unique('organizations_tenant_id_unique').on(t.tenantId, t.id),
  ],
);

/**
 * One organization, whichever roles it holds (0981). Tenant-scoped: it has no organization_id, so one party is
 * one organization for every legal entity of the tenant. `kind` is the legal form, never a role; roles live in
 * `partyRoles`. `legal_name` is the only required organization field.
 */
export const parties = appSchema.table(
  'parties',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    /** The neutral party number (`PTY-...`); old CUS-/VEN- codes are searchable through `partyAliases`. */
    code: text('code').notNull(),
    legalName: text('legal_name').notNull(),
    /** Normalized http(s) URL (written by the contracts' WebsiteSchema); nullable at rest. */
    website: text('website'),
    /** Upper-case PAN or VAT number, unique per tenant when present (parties_tenant_pan_vat_no_unique). */
    panVatNo: text('pan_vat_no'),
    industry: text('industry'),
    kind: text('kind', { enum: PARTY_KINDS }).notNull().default('company'),
    /** G: yes/no, and it applies to every role. */
    vatRegistered: boolean('vat_registered').notNull().default(false),
    /** Set together with addressCity or not at all (CHECK). */
    addressLine: text('address_line'),
    /** The address's city; the address's country is `country`. */
    addressCity: text('address_city'),
    /** ISO 3166-1 alpha-2; not 'NP' exactly when kind is 'foreign' (CHECK). */
    country: char('country', { length: 2 }).notNull().default('NP'),
    /** Derived from country when blank (Q-3); nullable at rest because only legal_name must be supplied. */
    defaultCurrency: char('default_currency', { length: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('parties_tenant_code_unique').on(t.tenantId, t.code),
    // Target of party_roles and the slim customer/vendor profile FKs.
    unique('parties_tenant_id_unique').on(t.tenantId, t.id),
    // R-1: at most one organization per PAN/VAT in a tenant, when present.
    uniqueIndex('parties_tenant_pan_vat_no_unique')
      .on(t.tenantId, t.panVatNo)
      .where(sql`${t.panVatNo} IS NOT NULL`),
    index('parties_legal_name_trgm_idx').using('gin', t.legalName.op('gin_trgm_ops')),
    index('parties_code_trgm_idx').using('gin', t.code.op('gin_trgm_ops')),
    index('parties_pan_vat_no_trgm_idx').using('gin', t.panVatNo.op('gin_trgm_ops')),
    index('parties_tenant_kind_idx').on(t.tenantId, t.kind),
    index('parties_tenant_country_idx').on(t.tenantId, t.country),
    check('parties_kind_check', sql`${t.kind} in ('company', 'proprietor', 'foreign')`),
    check(
      'parties_pan_vat_no_check',
      sql`${t.panVatNo} IS NULL OR ${t.panVatNo} ~ '^[A-Z0-9-]{5,20}$'`,
    ),
    check(
      'parties_pan_vat_no_domestic_check',
      sql`${t.country} <> 'NP' OR ${t.panVatNo} IS NULL OR ${t.panVatNo} ~ '^[0-9]{9}$'`,
    ),
    check('parties_foreign_country_check', sql`(${t.kind} = 'foreign') = (${t.country} <> 'NP')`),
    check('parties_country_check', sql`${t.country} ~ '^[A-Z]{2}$'`),
    check(
      'parties_address_check',
      sql`((${t.addressLine} IS NULL) = (${t.addressCity} IS NULL)) AND (${t.addressLine} IS NULL OR (btrim(${t.addressLine}) <> '' AND btrim(${t.addressCity}) <> ''))`,
    ),
    check('parties_default_currency_check', sql`${t.defaultCurrency} in ('NPR', 'INR', 'USD')`),
  ],
);

/**
 * One role an organization holds: customer, vendor or partner (0981, OQ-2). The composite primary key leads with
 * tenant_id, so it is both the check-tenancy rule and the exact FK target of the role-kind columns of documents.
 */
export const partyRoles = appSchema.table(
  'party_roles',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    partyId: uuid('party_id').notNull(),
    role: text('role', { enum: PARTY_ROLES }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'party_roles_pkey', columns: [t.tenantId, t.partyId, t.role] }),
    foreignKey({
      name: 'party_roles_party_fk',
      columns: [t.tenantId, t.partyId],
      foreignColumns: [parties.tenantId, parties.id],
    }).onDelete('cascade'),
    index('party_roles_tenant_role_idx').on(t.tenantId, t.role),
    check('party_roles_role_check', sql`${t.role} in ('customer', 'vendor', 'partner')`),
  ],
);

/**
 * A ZITADEL organization (a login container), mapped to the tenant and, for portal users, to a party role
 * (ADR 0027 section 2, 0981). The staff IdP org has no party. The API maps a token's org claim to a row here.
 */
export const idpOrgs = appSchema.table(
  'idp_orgs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    /** The organization id inside ZITADEL. Unique across tenants: it is looked up before the tenant is known. */
    zitadelOrgId: text('zitadel_org_id').notNull().unique('idp_orgs_zitadel_org_id_unique'),
    kind: text('kind', { enum: ORG_KINDS }).notNull(),
    /** NULL for the staff org; a party holding `kind` as a role for a customer or vendor org. */
    partyId: uuid('party_id'),
    name: text('name').notNull(),
    /**
     * The staff org's first-instance admin, the ZITADEL user id bootstrap-prod recorded (migration 0235): the sync hides
     * that person's row from the Users list. NULL elsewhere, and before bootstrap-prod records it.
     */
    firstInstanceAdminId: text('first_instance_admin_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('idp_orgs_kind_check', sql`${t.kind} in ('staff', 'customer', 'vendor')`),
    check('idp_orgs_party_check', sql`(${t.kind} = 'staff') = (${t.partyId} is null)`),
    // One staff IdP org per tenant (a partial unique index).
    uniqueIndex('idp_orgs_tenant_staff_unique')
      .on(t.tenantId)
      .where(sql`${t.kind} = 'staff'`),
    // One portal org per (party, role): a dual-role party has separate customer and vendor contexts (R-5).
    unique('idp_orgs_tenant_party_kind_unique').on(t.tenantId, t.partyId, t.kind),
    // A vendor party cannot sit behind a customer org because the role is part of the key.
    // MATCH SIMPLE: a staff row (NULL party_id) is not checked, which is intended.
    foreignKey({
      name: 'idp_orgs_tenant_party_kind_fk',
      columns: [t.tenantId, t.partyId, t.kind],
      foreignColumns: [partyRoles.tenantId, partyRoles.partyId, partyRoles.role],
    }),
    // Parent key for the (tenant_id, idp_org_id) FKs, ADR 0027 section 8.
    unique('idp_orgs_tenant_id_unique').on(t.tenantId, t.id),
  ],
);

/**
 * Written by the restore drill (infra/backup/restore-drill.sh) before each backup, then looked for in the
 * restored copy. bos_app may insert and read it, never change or delete a row.
 */
export const restoreCanary = opsSchema.table('restore_canary', {
  id: uuid('id').primaryKey().defaultRandom(),
  writtenAt: timestamp('written_at', { withTimezone: true }).notNull().defaultNow(),
});
