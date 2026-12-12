// People lane (P7): attendance.ts. Filled by H17; tables in plan names/people/tables.md section 3.
import { sql } from 'drizzle-orm';
import {
  check,
  date,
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
import { employees } from './people.js';
import { appSchema, organizations, tenants } from './platform.js';

export const ATTENDANCE_DEVICE_TRANSPORTS = ['file_import', 'push'] as const;
export const ATTENDANCE_DEVICE_STATUSES = ['active', 'retired'] as const;
export const ATTENDANCE_IMPORT_SOURCES = ['file', 'push'] as const;
export const ATTENDANCE_IMPORT_STATUSES = [
  'previewed',
  'committed',
  'expired',
  'discarded',
] as const;
export const ATTENDANCE_IMPORT_ERROR_CODES = [
  'bad_timestamp',
  'future_time',
  'unknown_device',
  'bad_format',
] as const;
export const ATTENDANCE_IMPORT_ERROR_STATUSES = ['open', 'resolved', 'ignored'] as const;

/** The shape of attendance_import_batches.rows while a batch is `previewed` (H17 section 7: the contracts mirror). */
export interface AttendanceImportRowsJson {
  punches: {
    lineNo: number;
    deviceUserId: string;
    punchedAt: string;
    punchType: string | null;
    verifyMode: string | null;
    payloadHash: string;
    state: 'new' | 'duplicate';
  }[];
  errors: {
    lineNo: number;
    rawLine: string;
    errorCode: (typeof ATTENDANCE_IMPORT_ERROR_CODES)[number];
  }[];
}

export const attendanceDevices = appSchema.table(
  'attendance_devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    serialNo: text('serial_no').notNull(),
    model: text('model'),
    location: text('location'),
    transport: text('transport', { enum: ATTENDANCE_DEVICE_TRANSPORTS })
      .notNull()
      .default('file_import'),
    status: text('status', { enum: ATTENDANCE_DEVICE_STATUSES }).notNull().default('active'),
    lastImportAt: timestamp('last_import_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_devices_tenant_id_unique').on(t.tenantId, t.id),
    unique('attendance_devices_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('attendance_devices_tenant_serial_no_unique').on(t.tenantId, t.serialNo),
    foreignKey({
      name: 'attendance_devices_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'attendance_devices_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('attendance_devices_transport_check', sql`${t.transport} in ('file_import', 'push')`),
    check('attendance_devices_status_check', sql`${t.status} in ('active', 'retired')`),
    check(
      'attendance_devices_name_check',
      sql`length(btrim(${t.name})) BETWEEN 1 AND 120 AND length(btrim(${t.serialNo})) BETWEEN 1 AND 80`,
    ),
    check('attendance_devices_version_check', sql`${t.version} >= 1`),
  ],
);

export const attendanceDeviceUsers = appSchema.table(
  'attendance_device_users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    deviceId: uuid('device_id'),
    deviceUserId: text('device_user_id').notNull(),
    employeeId: uuid('employee_id').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    createdBy: uuid('created_by').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_device_users_tenant_id_unique').on(t.tenantId, t.id),
    unique('attendance_device_users_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'attendance_device_users_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'attendance_device_users_device_fk',
      columns: [t.tenantId, t.organizationId, t.deviceId],
      foreignColumns: [
        attendanceDevices.tenantId,
        attendanceDevices.organizationId,
        attendanceDevices.id,
      ],
    }),
    foreignKey({
      name: 'attendance_device_users_employee_fk',
      columns: [t.tenantId, t.organizationId, t.employeeId],
      foreignColumns: [employees.tenantId, employees.organizationId, employees.id],
    }),
    foreignKey({
      name: 'attendance_device_users_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('attendance_device_users_tenant_org_employee_idx').on(
      t.tenantId,
      t.organizationId,
      t.employeeId,
    ),
    check(
      'attendance_device_users_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check('attendance_device_users_version_check', sql`${t.version} >= 1`),
  ],
);

export const attendanceImportBatches = appSchema.table(
  'attendance_import_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    deviceId: uuid('device_id').notNull(),
    source: text('source', { enum: ATTENDANCE_IMPORT_SOURCES }).notNull().default('file'),
    fileName: text('file_name'),
    fileSha256: text('file_sha256'),
    format: text('format').notNull(),
    status: text('status', { enum: ATTENDANCE_IMPORT_STATUSES }).notNull().default('previewed'),
    rowsTotal: integer('rows_total').notNull().default(0),
    rowsNew: integer('rows_new').notNull().default(0),
    rowsDuplicate: integer('rows_duplicate').notNull().default(0),
    rowsInvalid: integer('rows_invalid').notNull().default(0),
    rowsDigest: text('rows_digest'),
    punchMin: timestamp('punch_min', { withTimezone: true }),
    punchMax: timestamp('punch_max', { withTimezone: true }),
    rows: jsonb('rows').$type<AttendanceImportRowsJson>(),
    importedBy: uuid('imported_by').notNull(),
    committedAt: timestamp('committed_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_import_batches_tenant_id_unique').on(t.tenantId, t.id),
    unique('attendance_import_batches_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'attendance_import_batches_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'attendance_import_batches_device_fk',
      columns: [t.tenantId, t.organizationId, t.deviceId],
      foreignColumns: [
        attendanceDevices.tenantId,
        attendanceDevices.organizationId,
        attendanceDevices.id,
      ],
    }),
    foreignKey({
      name: 'attendance_import_batches_imported_by_user_fk',
      columns: [t.tenantId, t.importedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('attendance_import_batches_tenant_org_status_idx').on(
      t.tenantId,
      t.organizationId,
      t.status,
      t.createdAt,
    ),
    check('attendance_import_batches_source_check', sql`${t.source} in ('file', 'push')`),
    check(
      'attendance_import_batches_status_check',
      sql`${t.status} in ('previewed', 'committed', 'expired', 'discarded')`,
    ),
    check(
      'attendance_import_batches_rows_check',
      sql`${t.status} = 'previewed' OR ${t.rows} IS NULL`,
    ),
    check(
      'attendance_import_batches_committed_check',
      sql`(${t.status} = 'committed') = (${t.committedAt} IS NOT NULL)`,
    ),
    check('attendance_import_batches_version_check', sql`${t.version} >= 1`),
  ],
);

export const rawAttendanceLogs = appSchema.table(
  'raw_attendance_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    deviceId: uuid('device_id').notNull(),
    deviceUserId: text('device_user_id').notNull(),
    punchedAt: timestamp('punched_at', { withTimezone: true }).notNull(),
    punchType: text('punch_type'),
    verifyMode: text('verify_mode'),
    batchId: uuid('batch_id').notNull(),
    payloadHash: text('payload_hash').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('raw_attendance_logs_tenant_id_unique').on(t.tenantId, t.id),
    unique('raw_attendance_logs_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('raw_attendance_logs_tenant_org_payload_hash_unique').on(
      t.tenantId,
      t.organizationId,
      t.payloadHash,
    ),
    foreignKey({
      name: 'raw_attendance_logs_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'raw_attendance_logs_device_fk',
      columns: [t.tenantId, t.organizationId, t.deviceId],
      foreignColumns: [
        attendanceDevices.tenantId,
        attendanceDevices.organizationId,
        attendanceDevices.id,
      ],
    }),
    foreignKey({
      name: 'raw_attendance_logs_batch_fk',
      columns: [t.tenantId, t.organizationId, t.batchId],
      foreignColumns: [
        attendanceImportBatches.tenantId,
        attendanceImportBatches.organizationId,
        attendanceImportBatches.id,
      ],
    }),
    index('raw_attendance_logs_tenant_org_user_punched_idx').on(
      t.tenantId,
      t.organizationId,
      t.deviceUserId,
      t.punchedAt,
    ),
    index('raw_attendance_logs_tenant_org_batch_idx').on(t.tenantId, t.organizationId, t.batchId),
  ],
);

export const attendanceImportErrors = appSchema.table(
  'attendance_import_errors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    lineNo: integer('line_no').notNull(),
    rawLine: text('raw_line').notNull(),
    errorCode: text('error_code', { enum: ATTENDANCE_IMPORT_ERROR_CODES }).notNull(),
    status: text('status', { enum: ATTENDANCE_IMPORT_ERROR_STATUSES }).notNull().default('open'),
    resolvedBy: uuid('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolutionNote: text('resolution_note'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_import_errors_tenant_id_unique').on(t.tenantId, t.id),
    unique('attendance_import_errors_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('attendance_import_errors_tenant_org_batch_line_unique').on(
      t.tenantId,
      t.organizationId,
      t.batchId,
      t.lineNo,
    ),
    foreignKey({
      name: 'attendance_import_errors_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'attendance_import_errors_batch_fk',
      columns: [t.tenantId, t.organizationId, t.batchId],
      foreignColumns: [
        attendanceImportBatches.tenantId,
        attendanceImportBatches.organizationId,
        attendanceImportBatches.id,
      ],
    }),
    foreignKey({
      name: 'attendance_import_errors_resolved_by_user_fk',
      columns: [t.tenantId, t.resolvedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    index('attendance_import_errors_tenant_org_status_idx').on(
      t.tenantId,
      t.organizationId,
      t.status,
    ),
    check(
      'attendance_import_errors_error_code_check',
      sql`${t.errorCode} in ('bad_timestamp', 'future_time', 'unknown_device', 'bad_format')`,
    ),
    check(
      'attendance_import_errors_status_check',
      sql`${t.status} in ('open', 'resolved', 'ignored')`,
    ),
    check(
      'attendance_import_errors_resolved_check',
      sql`(${t.status} = 'open') = (${t.resolvedBy} IS NULL)`,
    ),
    check('attendance_import_errors_version_check', sql`${t.version} >= 1`),
  ],
);
