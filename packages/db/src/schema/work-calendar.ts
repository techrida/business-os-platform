// Work calendar (P7 unit H09; migration 0375_work_calendar.sql): weekend rules, holidays by BS year, the publish state
// of each BS year. The EXCLUDE constraint work_calendar_weekend_rules_no_overlap lives in SQL only.
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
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
import { appSchema, organizations, tenants } from './platform.js';

export const WORK_CALENDAR_STATUSES = ['active', 'retired'] as const;
export const HOLIDAY_KINDS = ['public', 'company'] as const;
export const HOLIDAY_AUDIENCES = ['all', 'female', 'male'] as const;
export const HOLIDAY_YEAR_STATUSES = ['draft', 'published'] as const;

export const workCalendars = appSchema.table(
  'work_calendars',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    status: text('status', { enum: WORK_CALENDAR_STATUSES }).notNull().default('active'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('work_calendars_tenant_id_unique').on(t.tenantId, t.id),
    unique('work_calendars_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'work_calendars_tenant_id_tenants_id_fk',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: 'work_calendars_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    uniqueIndex('work_calendars_one_default_per_entity')
      .on(t.tenantId, t.organizationId)
      .where(sql`${t.isDefault}`),
    check('work_calendars_status_check', sql`${t.status} in ('active', 'retired')`),
    check('work_calendars_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 120`),
    check('work_calendars_version_check', sql`${t.version} >= 1`),
  ],
);

export const workCalendarWeekendRules = appSchema.table(
  'work_calendar_weekend_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    calendarId: uuid('calendar_id').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    weekendDays: smallint('weekend_days').array().notNull(),
    halfDays: smallint('half_days')
      .array()
      .notNull()
      .default(sql`'{}'`),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('work_calendar_weekend_rules_tenant_id_unique').on(t.tenantId, t.id),
    unique('work_calendar_weekend_rules_tenant_org_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
    ),
    foreignKey({
      name: 'work_calendar_weekend_rules_tenant_id_tenants_id_fk',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: 'work_calendar_weekend_rules_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'work_calendar_weekend_rules_calendar_fk',
      columns: [t.tenantId, t.organizationId, t.calendarId],
      foreignColumns: [workCalendars.tenantId, workCalendars.organizationId, workCalendars.id],
    }),
    foreignKey({
      name: 'work_calendar_weekend_rules_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'work_calendar_weekend_rules_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check(
      'work_calendar_weekend_rules_days_check',
      sql`${t.weekendDays} <@ ARRAY[1,2,3,4,5,6,7]::smallint[] AND ${t.halfDays} <@ ARRAY[1,2,3,4,5,6,7]::smallint[] AND NOT (${t.weekendDays} && ${t.halfDays})`,
    ),
    check('work_calendar_weekend_rules_version_check', sql`${t.version} >= 1`),
  ],
);

export const holidays = appSchema.table(
  'holidays',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    calendarId: uuid('calendar_id').notNull(),
    holidayDate: date('holiday_date', { mode: 'string' }).notNull(),
    name: text('name').notNull(),
    nameNp: text('name_np'),
    kind: text('kind', { enum: HOLIDAY_KINDS }).notNull().default('public'),
    audience: text('audience', { enum: HOLIDAY_AUDIENCES }).notNull().default('all'),
    halfDay: boolean('half_day').notNull().default(false),
    bsYear: smallint('bs_year').notNull(),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('holidays_tenant_id_unique').on(t.tenantId, t.id),
    unique('holidays_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('holidays_tenant_org_calendar_date_audience_unique').on(
      t.tenantId,
      t.organizationId,
      t.calendarId,
      t.holidayDate,
      t.audience,
    ),
    foreignKey({
      name: 'holidays_tenant_id_tenants_id_fk',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: 'holidays_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'holidays_calendar_fk',
      columns: [t.tenantId, t.organizationId, t.calendarId],
      foreignColumns: [workCalendars.tenantId, workCalendars.organizationId, workCalendars.id],
    }),
    foreignKey({
      name: 'holidays_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('holidays_tenant_org_calendar_bs_year_idx').on(
      t.tenantId,
      t.organizationId,
      t.calendarId,
      t.bsYear,
    ),
    check('holidays_kind_check', sql`${t.kind} in ('public', 'company')`),
    check('holidays_audience_check', sql`${t.audience} in ('all', 'female', 'male')`),
    check('holidays_name_check', sql`length(btrim(${t.name})) BETWEEN 1 AND 160`),
    check('holidays_version_check', sql`${t.version} >= 1`),
  ],
);

export const holidayYears = appSchema.table(
  'holiday_years',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    calendarId: uuid('calendar_id').notNull(),
    bsYear: smallint('bs_year').notNull(),
    status: text('status', { enum: HOLIDAY_YEAR_STATUSES }).notNull().default('draft'),
    publishedBy: uuid('published_by'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    revision: integer('revision').notNull().default(0),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('holiday_years_tenant_id_unique').on(t.tenantId, t.id),
    unique('holiday_years_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('holiday_years_tenant_org_calendar_bs_year_unique').on(
      t.tenantId,
      t.organizationId,
      t.calendarId,
      t.bsYear,
    ),
    foreignKey({
      name: 'holiday_years_tenant_id_tenants_id_fk',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: 'holiday_years_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'holiday_years_calendar_fk',
      columns: [t.tenantId, t.organizationId, t.calendarId],
      foreignColumns: [workCalendars.tenantId, workCalendars.organizationId, workCalendars.id],
    }),
    foreignKey({
      name: 'holiday_years_published_by_user_fk',
      columns: [t.tenantId, t.publishedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('holiday_years_status_check', sql`${t.status} in ('draft', 'published')`),
    check(
      'holiday_years_published_check',
      sql`(${t.status} = 'published') = (${t.publishedAt} IS NOT NULL) AND (${t.publishedAt} IS NULL) = (${t.publishedBy} IS NULL)`,
    ),
    check('holiday_years_version_check', sql`${t.version} >= 1`),
  ],
);
