import { sql } from 'drizzle-orm';
import { check, foreignKey, index, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { users } from './identity.js';
import { appSchema, tenants } from './platform.js';

/** The two apps a person signs in to (C08). */
export const SIGN_IN_APPS = ['workspace', 'portal'] as const;

/** One sign-in of a person (C08, migration 0955). A log: no audit trigger; deleted after 180 days. */
export const userSignIns = appSchema.table(
  'user_sign_ins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id').notNull(),
    app: text('app', { enum: SIGN_IN_APPS }).notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    /** SHA-256 hex of the session id: the `<ref>` of `ws:sess:<ref>` / `pt:sess:<ref>`. Never the id itself. */
    sessionRef: text('session_ref').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'user_sign_ins_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('user_sign_ins_app_check', sql`${t.app} IN ('workspace', 'portal')`),
    check(
      'user_sign_ins_user_agent_check',
      sql`${t.userAgent} IS NULL OR length(${t.userAgent}) <= 500`,
    ),
    check('user_sign_ins_ip_check', sql`${t.ip} IS NULL OR length(${t.ip}) <= 64`),
    check('user_sign_ins_session_ref_check', sql`${t.sessionRef} ~ '^[0-9a-f]{64}$'`),
    index('user_sign_ins_tenant_user_at_idx').on(t.tenantId, t.userId, t.at),
    index('user_sign_ins_tenant_user_ref_idx').on(t.tenantId, t.userId, t.sessionRef),
    index('user_sign_ins_at_idx').on(t.at),
  ],
);
