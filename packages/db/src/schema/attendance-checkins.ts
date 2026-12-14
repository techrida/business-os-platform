// People lane (P7): attendance-checkins.ts. Filled by H18; tables in plan names/people/tables.md section 3.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { documents } from './documents.js';
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const CHECKIN_DIRECTIONS = ['in', 'out'] as const;
export const CHECKIN_LOCATION_STATUSES = [
  'captured',
  'denied',
  'unavailable',
  'not_collected',
  'purged',
] as const;
export const CHECKIN_PHOTO_STATUSES = [
  'pending',
  'clean',
  'missing',
  'infected',
  'not_collected',
  'purged',
] as const;
export const CHECKIN_WORK_MODES = ['remote', 'field', 'office'] as const;

export const attendanceConsents = appSchema.table(
  'attendance_consents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    consentVersion: integer('consent_version').notNull(),
    textSha256: text('text_sha256').notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }).notNull().defaultNow(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_consents_tenant_id_unique').on(t.tenantId, t.id),
    unique('attendance_consents_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'attendance_consents_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'attendance_consents_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    uniqueIndex('attendance_consents_one_live_per_employee')
      .on(t.tenantId, t.organizationId, t.employeeId)
      .where(sql`${t.withdrawnAt} IS NULL`),
    check(
      'attendance_consents_withdrawn_check',
      sql`${t.withdrawnAt} IS NULL OR ${t.withdrawnAt} >= ${t.acceptedAt}`,
    ),
  ],
);

export const attendanceCheckins = appSchema.table(
  'attendance_checkins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    direction: text('direction', { enum: CHECKIN_DIRECTIONS }).notNull(),
    serverTime: timestamp('server_time', { withTimezone: true }).notNull().defaultNow(),
    workDate: date('work_date', { mode: 'string' }).notNull(),
    clientTime: timestamp('client_time', { withTimezone: true }),
    latitude: numeric('latitude', { precision: 9, scale: 6 }),
    longitude: numeric('longitude', { precision: 9, scale: 6 }),
    accuracyM: numeric('accuracy_m', { precision: 8, scale: 2 }),
    locationStatus: text('location_status', { enum: CHECKIN_LOCATION_STATUSES }).notNull(),
    photoDocumentId: uuid('photo_document_id'),
    photoStatus: text('photo_status', { enum: CHECKIN_PHOTO_STATUSES }).notNull(),
    workMode: text('work_mode', { enum: CHECKIN_WORK_MODES }).notNull(),
    consentId: uuid('consent_id').notNull(),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_checkins_tenant_id_unique').on(t.tenantId, t.id),
    unique('attendance_checkins_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'attendance_checkins_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'attendance_checkins_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'attendance_checkins_consent_fk',
      columns: [t.tenantId, t.organizationId, t.consentId],
      foreignColumns: [
        attendanceConsents.tenantId,
        attendanceConsents.organizationId,
        attendanceConsents.id,
      ],
    }),
    foreignKey({
      name: 'attendance_checkins_photo_document_fk',
      columns: [t.tenantId, t.organizationId, t.photoDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    index('attendance_checkins_tenant_org_employee_date_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
      t.workDate,
    ),
    check('attendance_checkins_direction_check', sql`${t.direction} in ('in', 'out')`),
    check(
      'attendance_checkins_location_status_check',
      sql`${t.locationStatus} in ('captured', 'denied', 'unavailable', 'not_collected', 'purged')`,
    ),
    check(
      'attendance_checkins_photo_status_check',
      sql`${t.photoStatus} in ('pending', 'clean', 'missing', 'infected', 'not_collected', 'purged')`,
    ),
    check(
      'attendance_checkins_work_mode_check',
      sql`${t.workMode} in ('remote', 'field', 'office')`,
    ),
    check(
      'attendance_checkins_location_check',
      sql`(${t.locationStatus} = 'captured') = (${t.latitude} IS NOT NULL) AND (${t.latitude} IS NULL) = (${t.longitude} IS NULL) AND (${t.latitude} IS NOT NULL OR ${t.accuracyM} IS NULL)`,
    ),
    check(
      'attendance_checkins_coordinates_check',
      sql`(${t.latitude} IS NULL OR ${t.latitude} BETWEEN -90 AND 90) AND (${t.longitude} IS NULL OR ${t.longitude} BETWEEN -180 AND 180)`,
    ),
  ],
);
