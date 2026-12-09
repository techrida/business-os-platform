// Drizzle table for migration 0920_record_editors (unit C10): who changed the content of a draft version. The SQL
// migration is the source of truth; record-editors-schema.test.ts compares the two. Entity-owned.
import { sql } from 'drizzle-orm';
import { check, foreignKey, integer, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

/** The record types whose editors are barred from approving. A new type needs a migration that widens the CHECK. */
export const RECORD_EDITOR_SUBJECT_TYPES = ['quotation_version', 'contract_version'] as const;

export const recordEditors = appSchema.table(
  'record_editors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    subjectType: text('subject_type', { enum: RECORD_EDITOR_SUBJECT_TYPES }).notNull(),
    /** The version id. No FK: the table serves more than one record type. */
    subjectId: uuid('subject_id').notNull(),
    userId: uuid('user_id').notNull(),
    firstEditAt: timestamp('first_edit_at', { withTimezone: true }).notNull().defaultNow(),
    lastEditAt: timestamp('last_edit_at', { withTimezone: true }).notNull().defaultNow(),
    editCount: integer('edit_count').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('record_editors_tenant_id_unique').on(t.tenantId, t.id),
    unique('record_editors_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('record_editors_tenant_org_subject_user_unique').on(
      t.tenantId,
      t.organizationId,
      t.subjectType,
      t.subjectId,
      t.userId,
    ),
    foreignKey({
      name: 'record_editors_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'record_editors_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'record_editors_subject_type_check',
      sql`${t.subjectType} IN ('quotation_version', 'contract_version')`,
    ),
    check('record_editors_edit_count_check', sql`${t.editCount} >= 1`),
    check('record_editors_edit_times_check', sql`${t.lastEditAt} >= ${t.firstEditAt}`),
  ],
);
