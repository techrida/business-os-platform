// Drizzle tables for 0981_party_unified_schema: the unified contact, phone, email and legacy-alias tables that
// replace the split customer/vendor contact tables. The SQL migration is the source of truth; this file only types
// the queries, so keep the two in step (a change is a new migration, never an edit of an old one).
// All four tables are tenant-level (no organization_id): one contact list for every legal entity of the tenant.
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  foreignKey,
  index,
  integer,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, parties, tenants } from './platform.js';

/** Mirrors PhoneLabel of @bos/contracts (0192). */
export const PHONE_LABELS = ['mobile', 'work', 'home', 'landline'] as const;

/** I-1: the four labels one email address of a contact may carry (optional on the row). */
export const EMAIL_LABELS = ['work', 'personal', 'billing', 'other'] as const;

/** R-2: the kinds of legacy code a party keeps searchable after its neutral number took over. */
export const PARTY_ALIAS_KINDS = ['customer_number', 'vendor_code', 'legacy'] as const;

/**
 * A legacy code of a party (R-2): the old customer `number` (CUS-...) or the old party code (VEN-.../CUS-...),
 * kept searchable after `parties.code` became the neutral `PTY-...` number. Tenant-level, deleted with the party.
 */
export const partyAliases = appSchema.table(
  'party_aliases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    partyId: uuid('party_id').notNull(),
    code: text('code').notNull(),
    kind: text('kind', { enum: PARTY_ALIAS_KINDS }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('party_aliases_tenant_code_unique').on(t.tenantId, t.code),
    unique('party_aliases_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'party_aliases_party_fk',
      columns: [t.tenantId, t.partyId],
      foreignColumns: [parties.tenantId, parties.id],
    }).onDelete('cascade'),
    index('party_aliases_tenant_party_idx').on(t.tenantId, t.partyId),
    index('party_aliases_code_trgm_idx').using('gin', t.code.op('gin_trgm_ops')),
    check(
      'party_aliases_kind_check',
      sql`${t.kind} in ('customer_number', 'vendor_code', 'legacy')`,
    ),
  ],
);

/**
 * A person at a party (0981). Shared by every role the organization holds; the `receives_*` / `portal_contact`
 * flags say how each role context uses them (R-4). `email_norm` mirrors the primary row of `partyContactEmails`.
 * Tenant-level, like the party. Removed rows stay so old records that name the contact keep reading it.
 */
export const partyContacts = appSchema.table(
  'party_contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    partyId: uuid('party_id').notNull(),
    /** The required contact field. */
    fullName: text('full_name').notNull(),
    title: text('title'),
    /** Lower-cased and trimmed (CHECK); NULL when the contact has no email yet. */
    emailNorm: text('email_norm'),
    /** ISO 3166-1 alpha-2 (CHECK); may differ from the party's. Phones: partyContactPhones. */
    country: char('country', { length: 2 }).notNull().default('NP'),
    isPrimary: boolean('is_primary').notNull().default(false),
    /** C31 / I-1: receives invoices and payment reminders. */
    receivesBilling: boolean('receives_billing').notNull().default(false),
    /** R-4: receives procurement (purchase order, RFQ) mail in the vendor role context. */
    receivesProcurement: boolean('receives_procurement').notNull().default(false),
    /** R-4: the contact a portal invitation goes to. */
    portalContact: boolean('portal_contact').notNull().default(false),
    /** Removed from the party; the row stays so records that name the contact keep reading it. */
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: uuid('removed_by'),
    sortOrder: smallint('sort_order').notNull().default(0),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('party_contacts_tenant_id_unique').on(t.tenantId, t.id),
    // Target of the party-scoped contact FKs (leads, opportunities, quotation_versions, projects, contracts).
    unique('party_contacts_tenant_party_id_unique').on(t.tenantId, t.partyId, t.id),
    // At most one live primary contact per party (a removed row cannot be primary, by CHECK).
    uniqueIndex('party_contacts_tenant_party_primary_unique')
      .on(t.tenantId, t.partyId)
      .where(sql`${t.isPrimary}`),
    foreignKey({
      name: 'party_contacts_party_fk',
      columns: [t.tenantId, t.partyId],
      foreignColumns: [parties.tenantId, parties.id],
    }),
    foreignKey({
      name: 'party_contacts_removed_by_fk',
      columns: [t.tenantId, t.removedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('party_contacts_tenant_party_idx').on(t.tenantId, t.partyId),
    index('party_contacts_tenant_email_norm_idx').on(t.tenantId, t.emailNorm),
    index('party_contacts_full_name_trgm_idx').using('gin', t.fullName.op('gin_trgm_ops')),
    check(
      'party_contacts_email_norm_check',
      sql`${t.emailNorm} IS NULL OR ${t.emailNorm} = lower(btrim(${t.emailNorm}))`,
    ),
    check('party_contacts_country_check', sql`${t.country} ~ '^[A-Z]{2}$'`),
    check('party_contacts_sort_order_check', sql`${t.sortOrder} >= 0`),
    check('party_contacts_version_check', sql`${t.version} >= 1`),
    check('party_contacts_removed_check', sql`(${t.removedAt} IS NULL) = (${t.removedBy} IS NULL)`),
    check(
      'party_contacts_removed_primary_check',
      sql`${t.removedAt} IS NULL OR NOT ${t.isPrimary}`,
    ),
  ],
);

/**
 * A phone number of a party contact (0981; replaces customer_contact_phones and vendor_contact_phones).
 * Tenant-level, like the contact; deleted with it. One number per contact once, at most one primary.
 * A row is replaced, never edited, so there is no version.
 */
export const partyContactPhones = appSchema.table(
  'party_contact_phones',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    contactId: uuid('contact_id').notNull(),
    country: char('country', { length: 2 }).notNull(),
    e164: text('e164').notNull(),
    label: text('label', { enum: PHONE_LABELS }),
    sortOrder: smallint('sort_order').notNull().default(0),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('party_contact_phones_owner_e164_unique').on(t.tenantId, t.contactId, t.e164),
    foreignKey({
      name: 'party_contact_phones_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [partyContacts.tenantId, partyContacts.id],
    }).onDelete('cascade'),
    uniqueIndex('party_contact_phones_owner_primary_unique')
      .on(t.tenantId, t.contactId)
      .where(sql`${t.isPrimary}`),
    index('party_contact_phones_tenant_e164_idx').on(t.tenantId, t.e164),
    check('party_contact_phones_country_check', sql`${t.country} ~ '^[A-Z]{2}$'`),
    check('party_contact_phones_e164_check', sql`${t.e164} ~ '^\\+[1-9][0-9]{6,14}$'`),
    check(
      'party_contact_phones_label_check',
      sql`${t.label} in ('mobile', 'work', 'home', 'landline')`,
    ),
    check('party_contact_phones_sort_order_check', sql`${t.sortOrder} >= 0`),
  ],
);

/**
 * An email address of a party contact (0981): the full list, while `partyContacts.emailNorm` mirrors the primary.
 * `label` says what the address is for (I-1: four labels; a billing-labelled address is the billing recipient).
 * Tenant-level, like the contact; deleted with it.
 */
export const partyContactEmails = appSchema.table(
  'party_contact_emails',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    contactId: uuid('contact_id').notNull(),
    emailNorm: text('email_norm').notNull(),
    label: text('label', { enum: EMAIL_LABELS }),
    sortOrder: smallint('sort_order').notNull().default(0),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('party_contact_emails_owner_email_unique').on(t.tenantId, t.contactId, t.emailNorm),
    foreignKey({
      name: 'party_contact_emails_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [partyContacts.tenantId, partyContacts.id],
    }).onDelete('cascade'),
    uniqueIndex('party_contact_emails_owner_primary_unique')
      .on(t.tenantId, t.contactId)
      .where(sql`${t.isPrimary}`),
    index('party_contact_emails_tenant_email_norm_idx').on(t.tenantId, t.emailNorm),
    check(
      'party_contact_emails_email_norm_check',
      sql`${t.emailNorm} = lower(btrim(${t.emailNorm}))`,
    ),
    check(
      'party_contact_emails_label_check',
      sql`${t.label} in ('work', 'personal', 'billing', 'other')`,
    ),
    check('party_contact_emails_sort_order_check', sql`${t.sortOrder} >= 0`),
  ],
);

export type PartyAliasRow = typeof partyAliases.$inferSelect;
export type PartyContactRow = typeof partyContacts.$inferSelect;
export type PartyContactPhoneRow = typeof partyContactPhones.$inferSelect;
export type PartyContactEmailRow = typeof partyContactEmails.$inferSelect;
