// Drizzle table for migration 0985_user_invite_requests: employee invitations whose requested roles exceed the
// caller's live permissions, waiting for an eligible approver. The SQL in 0985_user_invite_requests.sql is the
// source of truth; keep the two in step (a change is a new migration, never an edit of 0985).
import { check, foreignKey, index, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

import { departments, MEMBERSHIP_LEVELS, users } from './identity.js';
import { employees } from './people.js';
import { appSchema, tenants } from './platform.js';

export const INVITE_REQUEST_STATUSES = [
  'pending_approval',
  'approved_sending',
  'sent',
  'rejected',
  'cancelled',
] as const;
export const INVITE_REQUEST_LEVELS = MEMBERSHIP_LEVELS;

export const userInviteRequests = appSchema.table(
  'user_invite_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    employeeId: uuid('employee_id'),
    email: text('email').notNull(),
    givenName: text('given_name').notNull(),
    familyName: text('family_name').notNull(),
    roles: text('roles').array().notNull(),
    departmentId: uuid('department_id'),
    level: text('level', { enum: MEMBERSHIP_LEVELS }).notNull().default('staff'),
    status: text('status', { enum: INVITE_REQUEST_STATUSES }).notNull().default('pending_approval'),
    requestedBy: uuid('requested_by').notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    resultingUserId: uuid('resulting_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('user_invite_requests_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'user_invite_requests_employee_fk',
      columns: [t.tenantId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.id],
    }),
    foreignKey({
      name: 'user_invite_requests_department_fk',
      columns: [t.tenantId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.id],
    }),
    foreignKey({
      name: 'user_invite_requests_requested_by_fk',
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'user_invite_requests_decided_by_fk',
      columns: [t.tenantId, t.decidedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'user_invite_requests_resulting_user_fk',
      columns: [t.tenantId, t.resultingUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'user_invite_requests_status_check',
      sql`${t.status} in ('pending_approval', 'approved_sending', 'sent', 'rejected', 'cancelled')`,
    ),
    check('user_invite_requests_level_check', sql`${t.level} in ('staff', 'manager', 'head')`),
    check('user_invite_requests_email_check', sql`length(btrim(${t.email})) BETWEEN 1 AND 320`),
    check(
      'user_invite_requests_given_name_check',
      sql`length(btrim(${t.givenName})) BETWEEN 1 AND 200`,
    ),
    check(
      'user_invite_requests_family_name_check',
      sql`length(btrim(${t.familyName})) BETWEEN 1 AND 200`,
    ),
    check(
      'user_invite_requests_rejection_reason_check',
      sql`${t.rejectionReason} IS NULL OR length(${t.rejectionReason}) <= 1000`,
    ),
    index('user_invite_requests_tenant_status_created_idx').on(t.tenantId, t.status, t.createdAt),
    index('user_invite_requests_tenant_employee_idx').on(t.tenantId, t.employeeId),
    index('user_invite_requests_tenant_requested_by_idx').on(t.tenantId, t.requestedBy),
  ],
);
