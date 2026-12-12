// app.sales_order_recurrences (P7 C21, migration 0930): the current term of a recurring sales order.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  integer,
  numeric,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { appSchema, organizations, tenants } from './platform.js';
import { salesOrders } from './sales.js';

export const RECURRENCE_FREQUENCIES = ['monthly', 'quarterly', 'half_yearly', 'yearly'] as const;
export const RECURRENCE_CALENDARS = ['bs', 'ad'] as const;
export const RECURRENCE_BILL_TIMINGS = ['advance', 'arrears'] as const;
export const RECURRENCE_RENEWAL_MODES = ['none', 'notify', 'extend'] as const;
export const RECURRENCE_STATUSES = ['active', 'ended'] as const;

export const salesOrderRecurrences = appSchema.table(
  'sales_order_recurrences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    salesOrderId: uuid('sales_order_id').notNull(),
    frequency: text('frequency', { enum: RECURRENCE_FREQUENCIES }).notNull(),
    calendar: text('calendar', { enum: RECURRENCE_CALENDARS }).notNull(),
    billTiming: text('bill_timing', { enum: RECURRENCE_BILL_TIMINGS }).notNull(),
    periodAmount: numeric('period_amount', { precision: 18, scale: 2 }).notNull(),
    termPeriods: integer('term_periods').notNull(),
    firstPeriodStart: date('first_period_start', { mode: 'string' }).notNull(),
    renewalMode: text('renewal_mode', { enum: RECURRENCE_RENEWAL_MODES })
      .notNull()
      .default('notify'),
    renewalNoticeDays: integer('renewal_notice_days').notNull().default(30),
    renewalNotifiedAt: timestamp('renewal_notified_at', { withTimezone: true }),
    status: text('status', { enum: RECURRENCE_STATUSES }).notNull().default('active'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endReason: text('end_reason'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('sales_order_recurrences_tenant_id_unique').on(t.tenantId, t.id),
    unique('sales_order_recurrences_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('sales_order_recurrences_order_unique').on(t.tenantId, t.organizationId, t.salesOrderId),
    foreignKey({
      name: 'sales_order_recurrences_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'sales_order_recurrences_sales_order_fk',
      columns: [t.tenantId, t.organizationId, t.salesOrderId],
      foreignColumns: [salesOrders.tenantId, salesOrders.organizationId, salesOrders.id],
    }),
    check(
      'sales_order_recurrences_frequency_check',
      sql`${t.frequency} in ('monthly', 'quarterly', 'half_yearly', 'yearly')`,
    ),
    check('sales_order_recurrences_calendar_check', sql`${t.calendar} in ('bs', 'ad')`),
    check(
      'sales_order_recurrences_bill_timing_check',
      sql`${t.billTiming} in ('advance', 'arrears')`,
    ),
    check('sales_order_recurrences_period_amount_check', sql`${t.periodAmount} > 0`),
    check('sales_order_recurrences_term_periods_check', sql`${t.termPeriods} BETWEEN 1 AND 60`),
    check(
      'sales_order_recurrences_renewal_mode_check',
      sql`${t.renewalMode} in ('none', 'notify', 'extend')`,
    ),
    check(
      'sales_order_recurrences_renewal_notice_days_check',
      sql`${t.renewalNoticeDays} BETWEEN 0 AND 365`,
    ),
    check('sales_order_recurrences_status_check', sql`${t.status} in ('active', 'ended')`),
    check(
      'sales_order_recurrences_ended_check',
      sql`(${t.status} = 'ended') = (${t.endedAt} IS NOT NULL AND ${t.endReason} IS NOT NULL)`,
    ),
    check('sales_order_recurrences_version_check', sql`${t.version} >= 1`),
  ],
);
