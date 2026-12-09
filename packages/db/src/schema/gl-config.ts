// Finance schema file, filled by F04 (P7). Created empty by F00 so no later unit edits packages/db/src/index.ts.
// gl_config_changes (0535): a chart, role or link change waiting for a second Finance person.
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

import { approvalRequests } from './approvals.js';
import { users } from './identity.js';
import { appSchema, organizations, tenants } from './platform.js';

export const GL_CONFIG_CHANGE_KINDS = [
  'account_create',
  'account_update',
  'account_retire',
  'template_load',
  'roles_set',
  'links_set',
] as const;
export const GL_CONFIG_CHANGE_STATUSES = [
  'pending_approval',
  'applied',
  'rejected',
  'withdrawn',
] as const;

/** A chart, role or link change of one entity, waiting for approval (trial and live books only). */
export const glConfigChanges = appSchema.table(
  'gl_config_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    kind: text('kind', { enum: GL_CONFIG_CHANGE_KINDS }).notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    summary: text('summary').notNull(),
    status: text('status', { enum: GL_CONFIG_CHANGE_STATUSES })
      .notNull()
      .default('pending_approval'),
    approvalRequestId: uuid('approval_request_id'),
    requestedBy: uuid('requested_by').notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('gl_config_changes_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'gl_config_changes_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'gl_config_changes_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'gl_config_changes_requested_by_user_fk',
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('gl_config_changes_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    check(
      'gl_config_changes_kind_check',
      sql`${t.kind} in ('account_create', 'account_update', 'account_retire', 'template_load', 'roles_set', 'links_set')`,
    ),
    check(
      'gl_config_changes_status_check',
      sql`${t.status} in ('pending_approval', 'applied', 'rejected', 'withdrawn')`,
    ),
    check('gl_config_changes_version_check', sql`${t.version} >= 1`),
    check('gl_config_changes_payload_check', sql`jsonb_typeof(${t.payload}) = 'object'`),
    check(
      'gl_config_changes_applied_check',
      sql`(${t.status} = 'applied') = (${t.appliedAt} IS NOT NULL)`,
    ),
  ],
);
