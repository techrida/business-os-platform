// Drizzle tables for migration 0350_posting_contract (P7 unit F01): gl_books (one row per entity: books state,
// generation, late-date policy) and adviser_signoffs (append-only register of adviser sign-offs). The SQL is the
// source of truth; posting-contract-schema.test.ts compares the two. Not modelled here: the guard trigger
// gl_books_guard, the append-only trigger and the REVOKE on adviser_signoffs.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { documents } from './documents.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const GL_BOOKS_STATES = ['setup', 'trial', 'live'] as const;
export const LATE_DATE_POLICIES = ['refuse', 'first_open_period'] as const;
export const ADVISER_SIGNOFF_AREAS = [
  'chart',
  'posting_rules',
  'vat',
  'tds',
  'fx',
  'depreciation',
  'payroll',
  'statements',
  'opening_balances',
] as const;

const money = (name: string) => numeric(name, { precision: 18, scale: 2 });

/** One row per entity. An entity with no row is read as the column defaults (state setup, policy first_open_period). */
export const glBooks = appSchema.table(
  'gl_books',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    state: text('state', { enum: GL_BOOKS_STATES }).notNull().default('setup'),
    currentGeneration: integer('current_generation').notNull().default(0),
    booksStartDate: date('books_start_date', { mode: 'string' }),
    trialStartedAt: timestamp('trial_started_at', { withTimezone: true }),
    trialStartedBy: uuid('trial_started_by'),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    openedBy: uuid('opened_by'),
    lateDatePolicy: text('late_date_policy', { enum: LATE_DATE_POLICIES })
      .notNull()
      .default('first_open_period'),
    roundingToleranceNpr: money('rounding_tolerance_npr').notNull().default('0.05'),
    stockValuationStartDate: date('stock_valuation_start_date', { mode: 'string' }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'gl_books_pkey', columns: [t.tenantId, t.organizationId] }),
    foreignKey({
      name: 'gl_books_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    check('gl_books_state_check', sql`${t.state} in ('setup', 'trial', 'live')`),
    foreignKey({
      name: 'gl_books_trial_started_by_user_fk',
      columns: [t.tenantId, t.trialStartedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'gl_books_opened_by_user_fk',
      columns: [t.tenantId, t.openedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'gl_books_late_date_policy_check',
      sql`${t.lateDatePolicy} in ('refuse', 'first_open_period')`,
    ),
    check('gl_books_version_check', sql`${t.version} >= 1`),
    check(
      'gl_books_live_check',
      sql`${t.state} <> 'live' OR (${t.openedAt} IS NOT NULL AND ${t.openedBy} IS NOT NULL)`,
    ),
    check('gl_books_generation_check', sql`${t.currentGeneration} >= 0`),
    check('gl_books_rounding_tolerance_check', sql`${t.roundingToleranceNpr} >= 0`),
  ],
);

/** Which rows a sign-off clears: one entry per table. */
export type AdviserSignoffCovers = { table: string; ids: string[] }[] | Record<string, never>;

/** Append-only: who signed which area, with the signed letter as a document. */
export const adviserSignoffs = appSchema.table(
  'adviser_signoffs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    area: text('area', { enum: ADVISER_SIGNOFF_AREAS }).notNull(),
    adviserName: text('adviser_name').notNull(),
    firm: text('firm'),
    signedOn: date('signed_on', { mode: 'string' }).notNull(),
    documentId: uuid('document_id').notNull(),
    covers: jsonb('covers')
      .$type<AdviserSignoffCovers>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    note: text('note'),
    recordedBy: uuid('recorded_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'adviser_signoffs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    unique('adviser_signoffs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    check(
      'adviser_signoffs_area_check',
      sql`${t.area} in ('chart', 'posting_rules', 'vat', 'tds', 'fx', 'depreciation', 'payroll', 'statements', 'opening_balances')`,
    ),
    foreignKey({
      name: 'adviser_signoffs_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'adviser_signoffs_recorded_by_user_fk',
      columns: [t.tenantId, t.recordedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    unique('adviser_signoffs_tenant_id_unique').on(t.tenantId, t.id),
    check('adviser_signoffs_adviser_name_check', sql`btrim(${t.adviserName}) <> ''`),
    check(
      'adviser_signoffs_covers_check',
      sql`jsonb_typeof(${t.covers}) = 'array' OR jsonb_typeof(${t.covers}) = 'object'`,
    ),
    index('adviser_signoffs_tenant_org_area_idx').on(
      t.tenantId,
      t.organizationId,
      t.area,
      t.signedOn,
    ),
  ],
);
