// Drizzle table for migration 0940_invoice_reminders (unit C25): the payment reminder log, one row per decision about
// one invoice. The SQL migration is the source of truth; invoice-reminders-schema.test.ts compares the two.
// Entity-owned. Rows are never updated. Not modelled: the partial index's WHERE clause is, but drizzle does not check
// it against the SQL.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  jsonb,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { invoices } from './invoicing.js';
import { appSchema, organizations, tenants } from './platform.js';

export const INVOICE_REMINDER_STATES = ['sent', 'skipped'] as const;
export const INVOICE_REMINDER_SKIP_REASONS = [
  'settled',
  'on_hold',
  'promise_open',
  'proof_pending',
  'opted_out',
  'no_recipient',
  'superseded',
  'switched_off',
] as const;

export const invoiceReminders = appSchema.table(
  'invoice_reminders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    /** `before_<n>`, `on_due`, `after_<n>` (a step of the rules) or `manual`. */
    stepKey: text('step_key').notNull(),
    /** The Kathmandu day the step fell due (today for a manual reminder). */
    dueOn: date('due_on', { mode: 'string' }).notNull(),
    state: text('state', { enum: INVOICE_REMINDER_STATES }).notNull(),
    skipReason: text('skip_reason', { enum: INVOICE_REMINDER_SKIP_REASONS }),
    /** The email row (app.outbox). No FK: see the migration's header. */
    outboxId: uuid('outbox_id'),
    /** `{ name, emailMasked }[]`. */
    recipients: jsonb('recipients')
      .$type<{ name: string; emailMasked: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** NULL = the job. */
    sentBy: uuid('sent_by'),
    overrideReason: text('override_reason'),
    /** The collection call (app.activities) the step planned. No FK: see the migration's header. */
    collectionActivityId: uuid('collection_activity_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('invoice_reminders_tenant_id_unique').on(t.tenantId, t.id),
    unique('invoice_reminders_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'invoice_reminders_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'invoice_reminders_invoice_fk',
      columns: [t.tenantId, t.organizationId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.organizationId, invoices.id],
    }),
    foreignKey({
      name: 'invoice_reminders_sent_by_fk',
      columns: [t.tenantId, t.sentBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'invoice_reminders_step_key_check',
      sql`${t.stepKey} ~ '^(before_[0-9]{1,3}|after_[0-9]{1,3}|on_due|manual)$'`,
    ),
    check('invoice_reminders_state_check', sql`${t.state} IN ('sent', 'skipped')`),
    check(
      'invoice_reminders_skip_reason_check',
      sql`${t.skipReason} IN ('settled', 'on_hold', 'promise_open', 'proof_pending', 'opted_out', 'no_recipient', 'superseded', 'switched_off')`,
    ),
    check(
      'invoice_reminders_skipped_check',
      sql`(${t.state} = 'skipped') = (${t.skipReason} IS NOT NULL)`,
    ),
    check(
      'invoice_reminders_override_reason_check',
      sql`${t.overrideReason} IS NULL OR length(${t.overrideReason}) BETWEEN 1 AND 1000`,
    ),
    uniqueIndex('invoice_reminders_one_auto_step_idx')
      .on(t.tenantId, t.organizationId, t.invoiceId, t.stepKey)
      .where(sql`${t.stepKey} <> 'manual'`),
    index('invoice_reminders_tenant_org_invoice_idx').on(
      t.tenantId,
      t.organizationId,
      t.invoiceId,
      t.createdAt,
    ),
  ],
);
