// Drizzle tables for migration 0850_record_comments (unit C01): comments on business records and their mentions.
// The SQL migration is the source of truth; comments-schema.test.ts compares the two. Entity-owned.
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const recordComments = appSchema.table(
  'record_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    /** A key of the API's comment subject registry (lead, opportunity, ...). */
    subjectType: text('subject_type').notNull(),
    /** The parent record's id. No FK: the parent table differs per subject type. */
    subjectId: uuid('subject_id').notNull(),
    authorUserId: uuid('author_user_id').notNull(),
    body: text('body').notNull(),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: uuid('removed_by'),
    removeReason: text('remove_reason'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('record_comments_tenant_id_unique').on(t.tenantId, t.id),
    unique('record_comments_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'record_comments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'record_comments_author_fk',
      columns: [t.tenantId, t.authorUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'record_comments_removed_by_fk',
      columns: [t.tenantId, t.removedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('record_comments_subject_type_check', sql`${t.subjectType} ~ '^[a-z][a-z0-9_]{1,39}$'`),
    check('record_comments_body_check', sql`length(${t.body}) BETWEEN 1 AND 10000`),
    check(
      'record_comments_remove_reason_check',
      sql`${t.removeReason} IS NULL OR length(${t.removeReason}) BETWEEN 1 AND 1000`,
    ),
    check(
      'record_comments_removed_check',
      sql`(${t.removedAt} IS NULL) = (${t.removedBy} IS NULL)`,
    ),
    check('record_comments_version_check', sql`${t.version} >= 1`),
    index('record_comments_subject_idx').on(
      t.tenantId,
      t.organizationId,
      t.subjectType,
      t.subjectId,
      t.createdAt,
    ),
  ],
);

export const recordCommentMentions = appSchema.table(
  'record_comment_mentions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    commentId: uuid('comment_id').notNull(),
    userId: uuid('user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('record_comment_mentions_tenant_id_unique').on(t.tenantId, t.id),
    unique('record_comment_mentions_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('record_comment_mentions_tenant_comment_user_unique').on(
      t.tenantId,
      t.commentId,
      t.userId,
    ),
    foreignKey({
      name: 'record_comment_mentions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'record_comment_mentions_comment_fk',
      columns: [t.tenantId, t.organizationId, t.commentId],
      foreignColumns: [recordComments.tenantId, recordComments.organizationId, recordComments.id],
    }),
    foreignKey({
      name: 'record_comment_mentions_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
  ],
);
