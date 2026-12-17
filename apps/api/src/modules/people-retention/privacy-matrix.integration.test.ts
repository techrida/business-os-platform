import 'reflect-metadata';

import {
  SYSTEM_ROLE_SELECT_COLUMNS,
  SYSTEM_ROLE_SELECT_TABLES,
} from '../../../../../packages/db/src/system-role.js';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PEOPLE_TABLES = [
  'app.employees',
  'app.employee_identifiers',
  'app.employee_bank_accounts',
  'app.employee_position_assignments',
  'app.employee_manager_assignments',
  'app.employee_documents',
  'app.documents',
  'app.leave_requests',
  'app.leave_balance_entries',
  'app.attendance_days',
  'app.attendance_checkins',
  'app.attendance_consents',
  'app.raw_attendance_logs',
  'app.attendance_corrections',
  'app.expense_claims',
  'app.travel_advances',
  'app.performance_reviews',
  'app.payroll_manual_inputs',
  'app.payroll_input_registers',
  'app.payroll_input_lines',
  'app.payroll_input_exceptions',
] as const;

const PRIVATE_DOCUMENT_VERSION_COLUMNS = [
  'organization_id',
  'document_id',
  'version',
  'filename',
  'declared_mime',
  'detected_mime',
  'size_bytes',
  'sha256',
  'storage_key',
  'status',
  'scan_signature',
  'scan_engine',
  'scanned_at',
  'uploaded_by',
  'created_at',
  'updated_at',
] as const;

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await createTestDatabase();
});

afterAll(async () => {
  await testDb?.drop();
});

describe('bos_system People privacy (H27 S1)', () => {
  it('cannot read any People table', async () => {
    const client = new Client({ connectionString: testDb.systemUrl });
    await client.connect();
    try {
      for (const table of PEOPLE_TABLES) {
        let error: unknown;
        try {
          await client.query(`SELECT 1 FROM ${table} LIMIT 1`);
        } catch (caught) {
          error = caught;
        }
        expect((error as { code?: string } | undefined)?.code, table).toBe('42501');
      }
    } finally {
      await client.end();
    }
  });

  it('has no whole-table People grant and cannot read private document version columns', async () => {
    expect(PEOPLE_TABLES.every((table) => !SYSTEM_ROLE_SELECT_TABLES.includes(table))).toBe(true);
    expect(SYSTEM_ROLE_SELECT_TABLES).not.toContain('app.document_versions');
    expect(SYSTEM_ROLE_SELECT_COLUMNS['app.document_versions']).toEqual(['id', 'tenant_id']);

    const client = new Client({ connectionString: testDb.systemUrl });
    await client.connect();
    try {
      await expect(
        client.query('SELECT id, tenant_id FROM app.document_versions LIMIT 1'),
      ).resolves.toBeDefined();
      let filenameError: unknown;
      try {
        await client.query('SELECT filename FROM app.document_versions LIMIT 1');
      } catch (caught) {
        filenameError = caught;
      }
      expect((filenameError as { code?: string } | undefined)?.code).toBe('42501');
      for (const column of PRIVATE_DOCUMENT_VERSION_COLUMNS) {
        let error: unknown;
        try {
          await client.query(`SELECT ${column} FROM app.document_versions LIMIT 1`);
        } catch (caught) {
          error = caught;
        }
        expect(
          (error as { code?: string } | undefined)?.code,
          `app.document_versions.${column}`,
        ).toBe('42501');
      }
    } finally {
      await client.end();
    }
  });
});
