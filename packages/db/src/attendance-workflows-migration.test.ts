import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import {
  createStaffUser,
  createTenantWithEntity,
  type TenantWithEntity,
} from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const TAG = '0466_attendance_workflows';

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface Journal {
  entries: JournalEntry[];
}

const ATTENDANCE_CORRECTION_SPEC = {
  documentType: 'attendance_correction',
  steps: [
    {
      id: 'line_manager',
      kind: 'fact_user',
      fact: 'lineManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Line manager approval',
    },
    {
      id: 'hr',
      kind: 'role',
      role: 'hr',
      reason: 'HR applies the correction',
    },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'lockedPeriod', op: 'eq', value: true },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because the attendance period is locked',
      },
      position: 'end',
      reason: 'The correction is for a locked attendance period',
    },
  ],
  distinctApprovers: false,
  sla: {
    remindAfterHours: 24,
    escalateAfterHours: 72,
    escalateTo: { role: 'management' },
  },
};

const PAYROLL_PERIOD_REOPEN_SPEC = {
  documentType: 'payroll_period_reopen',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance confirms the payroll run has not used the register',
    },
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Management approves reopening a locked period',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: {
    remindAfterHours: 24,
    escalateAfterHours: 72,
    escalateTo: { role: 'management' },
  },
};

let testDb: TestDatabase;
let pool: Pool;
let folder: string;
let statements: string[] = [];
let withWorkflow: TenantWithEntity;
let withoutWorkflow: TenantWithEntity;

async function writeAs<T>(
  org: TenantWithEntity,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:h22-workflow-test'],
      ['bos.correlation_id', randomUUID()],
      ['bos.tenant_id', org.tenantId],
      ['bos.organization_id', org.organizationId],
    ]) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function seedEntity(withDefinition: boolean): Promise<TenantWithEntity> {
  const entity = await createTenantWithEntity(pool);
  await createStaffUser(pool, entity);
  await writeAs(entity, async (client) => {
    await client.query(
      `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, user_id)
       VALUES ($1, $2, $3, 'Attendance Employee', NULL)`,
      [entity.tenantId, entity.organizationId, `E-${randomUUID().slice(0, 8)}`],
    );
    if (withDefinition) {
      await client.query(
        `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
         VALUES ($1, $2, 'existing_test_workflow', 'Existing test workflow', 'existing_test_workflow')`,
        [entity.tenantId, entity.organizationId],
      );
    }
  });
  return entity;
}

async function runStatementsAgain(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of statements) {
      if (statement.trim() !== '') await client.query(statement);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function attendanceWorkflows(entity: TenantWithEntity) {
  const { rows } = await pool.query<{
    key: string;
    name: string;
    document_type: string;
    version: number;
    status: string;
    spec: unknown;
    version_count: string;
  }>(
    `SELECT wd.key, wd.name, wd.document_type, wv.version, wv.status, wv.spec,
            (SELECT count(*)::text FROM app.workflow_versions all_versions
              WHERE all_versions.definition_id = wd.id) AS version_count
       FROM app.workflow_definitions wd
       LEFT JOIN app.workflow_versions wv ON wv.id = wd.current_version_id
      WHERE wd.tenant_id = $1 AND wd.organization_id = $2
        AND wd.document_type IN ('attendance_correction', 'payroll_period_reopen')
      ORDER BY wd.document_type`,
    [entity.tenantId, entity.organizationId],
  );
  return rows;
}

beforeAll(async () => {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === TAG);
  expect(index, `${TAG} is journaled`).toBeGreaterThan(0);
  folder = await mkdtemp(join(tmpdir(), 'bos-before-h22-workflows-'));
  await mkdir(join(folder, 'meta'));
  const before = journal.entries.slice(0, index);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: before }),
  );
  for (const entry of before) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  statements = (await readFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), 'utf8')).split(
    '--> statement-breakpoint',
  );
  testDb = await createTestDatabase({ migrated: false });
  pool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  await runMigrations(testDb.ownerUrl, folder);
  withWorkflow = await seedEntity(true);
  withoutWorkflow = await seedEntity(false);
  await writeFile(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, index + 1) }),
  );
  await copyFile(join(MIGRATIONS_FOLDER, `${TAG}.sql`), join(folder, `${TAG}.sql`));
  await runMigrations(testDb.ownerUrl, folder);
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

describe('0466 attendance workflows migration', () => {
  it('S1 publishes v1 of both routes once, only where workflows exist', async () => {
    const seeded = await attendanceWorkflows(withWorkflow);
    expect(seeded).toHaveLength(2);
    expect(seeded).toEqual([
      {
        key: 'attendance_correction',
        name: 'Attendance correction',
        document_type: 'attendance_correction',
        version: 1,
        status: 'published',
        spec: ATTENDANCE_CORRECTION_SPEC,
        version_count: '1',
      },
      {
        key: 'payroll_period_reopen',
        name: 'Payroll period reopening',
        document_type: 'payroll_period_reopen',
        version: 1,
        status: 'published',
        spec: PAYROLL_PERIOD_REOPEN_SPEC,
        version_count: '1',
      },
    ]);
    expect(await attendanceWorkflows(withoutWorkflow)).toEqual([]);
    const before = await attendanceWorkflows(withWorkflow);
    await runStatementsAgain();
    await runStatementsAgain();
    expect(await attendanceWorkflows(withWorkflow)).toEqual(before);
    expect(await attendanceWorkflows(withoutWorkflow)).toEqual([]);
  });
});
