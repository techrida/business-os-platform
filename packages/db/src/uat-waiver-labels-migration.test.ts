// Migration 0302 on real Postgres: an entity still on the seeded uat_waiver route gets the project-value route as
// its next published version (the old one retired, unchanged), audited as system:migration-0302; an entity whose
// admin changed the route, and every other document type, are untouched; and rerunning the SQL changes nothing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { createTenantWithEntity, inFixtureTx } from './testing/fixtures.js';
import { migrateWhere, rerunMigration } from './testing/migration-harness.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const ACTOR = 'system:migration-0302';
const SQL_FILE = join(MIGRATIONS_FOLDER, '0302_uat_waiver_labels.sql');

type WaiverSpec = Record<string, unknown> & {
  documentType: string;
  steps: { reason: string; [key: string]: unknown }[];
  rules: { reason?: string; add?: { reason?: string } }[];
};

function migrationSpec(name: 'v_old' | 'v_new'): WaiverSpec {
  const match = new RegExp(`${name} jsonb := '([^']+)'::jsonb;`).exec(
    readFileSync(SQL_FILE, 'utf8'),
  );
  if (!match) throw new Error(`${name} not found in migration 0302`);
  return JSON.parse(match[1]!) as WaiverSpec;
}

let testDb: TestDatabase;

beforeAll(async () => {
  testDb = await createTestDatabase({ migrated: false });
});

afterAll(async () => {
  await testDb?.drop();
});

function ownerUrl(): string {
  return testDb.ownerUrl;
}

/** A workflow with its versions in order; the last one is published and current, the earlier ones retired. */
async function seedWorkflow(
  pool: Pool,
  t: { tenantId: string; organizationId: string },
  key: string,
  specs: unknown[],
): Promise<string> {
  return inFixtureTx(pool, t, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, $3, $3) RETURNING id`,
      [t.tenantId, t.organizationId, key],
    );
    const definitionId = rows[0]!.id;
    let current = '';
    for (const [i, spec] of specs.entries()) {
      const last = i === specs.length - 1;
      const v = await c.query<{ id: string }>(
        `INSERT INTO app.workflow_versions
           (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, now(), NULL) RETURNING id`,
        [
          t.tenantId,
          t.organizationId,
          definitionId,
          i + 1,
          last ? 'published' : 'retired',
          JSON.stringify(spec),
        ],
      );
      current = v.rows[0]!.id;
    }
    await c.query('UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2', [
      current,
      definitionId,
    ]);
    return definitionId;
  });
}

interface VersionRow {
  version: number;
  status: string;
  spec: WaiverSpec;
  current: boolean;
}

async function versionsOf(pool: Pool, definitionId: string): Promise<VersionRow[]> {
  const { rows } = await pool.query<VersionRow>(
    `SELECT v.version, v.status, v.spec, (d.current_version_id = v.id) AS current
     FROM app.workflow_versions v JOIN app.workflow_definitions d ON d.id = v.definition_id
     WHERE v.definition_id = $1 ORDER BY v.version`,
    [definitionId],
  );
  return rows;
}

describe('0302 UAT waiver project-value labels', () => {
  it('moves only entities on the seeded route, keeps the old version, and is idempotent', async () => {
    const url = ownerUrl();
    await migrateWhere(url, (n) => n < 302, 'bos-pre-0302-');
    const pool = new Pool({ connectionString: url, max: 2 });
    try {
      const vOld = migrationSpec('v_old');
      const vNew = migrationSpec('v_new');
      // A: the seeded waiver route and an unrelated change-request route.
      const a = await createTenantWithEntity(pool);
      const aWaiver = await seedWorkflow(pool, a, 'uat_waiver', [vOld]);
      const changeRequest = {
        documentType: 'change_request',
        steps: [],
        rules: [],
        distinctApprovers: true,
        sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
      };
      const aChangeRequest = await seedWorkflow(pool, a, 'change_request', [changeRequest]);

      // B: an admin already published their own UAT waiver route as v2.
      const b = await createTenantWithEntity(pool);
      const edited = {
        ...vOld,
        steps: [{ ...vOld.steps[0]!, reason: 'Our own route' }],
      };
      const bWaiver = await seedWorkflow(pool, b, 'uat_waiver', [vOld, edited]);

      await runMigrations(url);

      const aVersions = await versionsOf(pool, aWaiver);
      expect(aVersions.map((v) => [v.version, v.status, v.current])).toEqual([
        [1, 'retired', false],
        [2, 'published', true],
      ]);
      expect(aVersions[0]!.spec).toEqual(vOld);
      expect(aVersions[1]!.spec).toEqual(vNew);
      expect(aVersions[1]!.spec.rules[0]?.add?.reason).toBe(
        'Founder approval because the project value exceeds NPR 1,000,000.00',
      );
      expect(aVersions[1]!.spec.rules[0]?.reason).toBe(
        'Project value of NPR {amountNpr} is above NPR 1,000,000.00',
      );

      // A's change-request route and B's edited route are left alone.
      const changeVersions = await versionsOf(pool, aChangeRequest);
      expect(changeVersions.map((v) => [v.version, v.status, v.current])).toEqual([
        [1, 'published', true],
      ]);
      expect(changeVersions[0]!.spec).toEqual(changeRequest);
      const bVersions = await versionsOf(pool, bWaiver);
      expect(bVersions.map((v) => [v.version, v.status, v.current])).toEqual([
        [1, 'retired', false],
        [2, 'published', true],
      ]);
      expect(bVersions[1]!.spec).toEqual(edited);

      // Audited as the migration, in A only.
      const audited = await pool.query<{ tenant_id: string }>(
        `SELECT DISTINCT tenant_id FROM audit.audit_events
         WHERE actor_id = $1 AND entity_type IN ('workflow_versions', 'workflow_definitions')`,
        [ACTOR],
      );
      expect(audited.rows.map((r) => r.tenant_id)).toEqual([a.tenantId]);

      await rerunMigration(pool, '0302_uat_waiver_labels.sql');
      expect(
        (await versionsOf(pool, aWaiver)).map((v) => [v.version, v.status, v.current]),
      ).toEqual([
        [1, 'retired', false],
        [2, 'published', true],
      ]);
    } finally {
      await pool.end();
    }
  });
});
