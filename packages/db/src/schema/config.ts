// Drizzle tables for migration 0003_config: versioned settings, gap-free number series and manual FX rates.
// Serves the audit NFR (settings keep their history) and the finance NFR (document numbers have no gaps).
// The SQL in migrations/0003_config.sql is the source of truth; this file only types the queries, so keep
// the two in step (a change is a new migration, never an edit of 0003).
import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { appSchema, organizations, tenants } from './platform.js';

/** Currencies that may have a manual rate to NPR. NPR itself needs none. */
export const FX_CURRENCIES = ['INR', 'USD'] as const;

/** Append-only: a change inserts the next `version` of the key. A trigger refuses UPDATE and DELETE. */
export const settings = appSchema.table(
  'settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    key: text('key').notNull(),
    version: integer('version').notNull(),
    value: jsonb('value').notNull(),
    /** `app.users.id` of the editor; no foreign key, NULL when a system job wrote it. */
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('settings_tenant_org_key_version_unique').on(
      t.tenantId,
      t.organizationId,
      t.key,
      t.version,
    ),
    check('settings_version_check', sql`${t.version} >= 1`),
    // ADR 0027 section 8 (migration 0014_composite_keys).
    foreignKey({
      name: 'settings_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
  ],
);

/** One counter row per series and fiscal year. NumberingService locks it to hand out the next number. */
export const numberSeries = appSchema.table(
  'number_series',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    key: text('key').notNull(),
    /** Nepali fiscal year such as `2082/83`. */
    fiscalYear: text('fiscal_year').notNull(),
    prefix: text('prefix').notNull(),
    nextValue: bigint('next_value', { mode: 'number' }).notNull().default(1),
    pad: integer('pad').notNull().default(5),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('number_series_tenant_org_key_fy_unique').on(
      t.tenantId,
      t.organizationId,
      t.key,
      t.fiscalYear,
    ),
    check('number_series_next_value_check', sql`${t.nextValue} >= 1`),
    check('number_series_pad_check', sql`${t.pad} >= 1`),
    // ADR 0027 section 8 (migration 0014_composite_keys).
    foreignKey({
      name: 'number_series_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
  ],
);

/** Manual exchange rate to NPR for one currency on one date. Tenant-scoped: a rate is a market fact (ADR 0027).
 * A correction never edits a rate: it supersedes the row and adds the next revision (P7 unit F22).
 */
export const fxRates = appSchema.table(
  'fx_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    currency: char('currency', { length: 3, enum: FX_CURRENCIES }).notNull(),
    /** numeric as a string, so no float ever touches a rate. Wrap it in decimal.js. */
    rateNpr: numeric('rate_npr', { precision: 18, scale: 6 }).notNull(),
    source: text('source'),
    rateDate: date('rate_date').notNull(),
    /** `app.users.id` of the person who entered it; no foreign key, like settings.created_by. */
    enteredBy: uuid('entered_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** 1 as entered; an approved correction adds a new row for the same day with revision + 1 (0620, P7 unit F22). */
    revision: integer('revision').notNull().default(1),
    /** Set on the old row when a correction of it is approved. The current rate of a day has this null. */
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
  },
  (t) => [
    unique('fx_rates_tenant_currency_date_revision_unique').on(
      t.tenantId,
      t.currency,
      t.rateDate,
      t.revision,
    ),
    unique('fx_rates_tenant_id_unique').on(t.tenantId, t.id),
    uniqueIndex('fx_rates_tenant_currency_date_current_unique')
      .on(t.tenantId, t.currency, t.rateDate)
      .where(sql`${t.supersededAt} IS NULL`),
    check('fx_rates_revision_check', sql`${t.revision} >= 1`),
    check('fx_rates_currency_check', sql`${t.currency} in ('INR', 'USD')`),
    check('fx_rates_rate_npr_check', sql`${t.rateNpr} > 0`),
  ],
);
