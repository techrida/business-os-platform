// Finance schema file, filled by F33 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// opening_item_imports (0640): CSV batches of opening receivables and payables. The partial unique index
// manual_journals_tenant_org_opening_unique (0640) lives on F10's table and is not modelled here.
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const OPENING_ITEM_IMPORT_STATUSES = ['previewed', 'committed', 'expired'] as const;

/** One CSV of opening receivables and payables. rows: OpeningItemRow[] of @bos/contracts; [] once expired. */
export const openingItemImports = appSchema.table(
  'opening_item_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    status: text('status', { enum: OPENING_ITEM_IMPORT_STATUSES }).notNull().default('previewed'),
    fileName: text('file_name').notNull(),
    rowCount: integer('row_count').notNull(),
    validCount: integer('valid_count').notNull(),
    errorCount: integer('error_count').notNull(),
    rows: jsonb('rows').$type<Record<string, unknown>[]>().notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    committedBy: uuid('committed_by'),
    committedAt: timestamp('committed_at', { withTimezone: true }),
  },
  (t) => [
    unique('opening_item_imports_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'opening_item_imports_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'opening_item_imports_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'opening_item_imports_committed_by_user_fk',
      columns: [t.tenantId, t.committedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'opening_item_imports_status_check',
      sql`${t.status} in ('previewed', 'committed', 'expired')`,
    ),
    check(
      'opening_item_imports_file_name_check',
      sql`btrim(${t.fileName}) <> '' AND length(${t.fileName}) <= 200`,
    ),
    check(
      'opening_item_imports_counts_check',
      sql`${t.rowCount} between 0 and 2000 AND ${t.validCount} >= 0 AND ${t.errorCount} >= 0 AND ${t.rowCount} = ${t.validCount} + ${t.errorCount}`,
    ),
    check('opening_item_imports_rows_check', sql`jsonb_typeof(${t.rows}) = 'array'`),
    check(
      'opening_item_imports_committed_check',
      sql`(${t.status} = 'committed') = (${t.committedAt} IS NOT NULL AND ${t.committedBy} IS NOT NULL)`,
    ),
    index('opening_item_imports_tenant_org_created_idx').on(
      t.tenantId,
      t.organizationId,
      t.createdAt,
    ),
  ],
);
