import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool } from 'pg';

import { createDb } from '../client.js';
import { MIGRATIONS_FOLDER } from '../migrate.js';
import { type FixturePool, inFixtureTx } from './fixtures.js';

export interface MigrationScope {
  tenantId: string;
  organizationId: string;
}

export interface PublishedWorkflowRow {
  key: string;
  name: string;
  document_type: string;
  version: number;
  status: string;
  spec: Record<string, unknown>;
  current: boolean;
}

/** Migrates through the migrations whose file number passes `keep`. */
export async function migrateWhere(
  url: string,
  keep: (number: number) => boolean,
  prefix = 'bos-mig-',
): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  try {
    cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
    const journalPath = join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => keep(Number(entry.tag.slice(0, 4))));
    writeFileSync(journalPath, JSON.stringify(journal));
    const { db, close } = createDb(url, { max: 1 });
    try {
      await migrate(db, { migrationsFolder: folder });
    } finally {
      await close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Creates a temp migrations folder holding `journal.entries.slice(0, end)`. Caller removes it. */
export async function folderOf(
  journal: { entries: { tag: string }[] },
  end: number,
  name: string,
): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), `bos-${name}-`));
  await mkdir(join(folder, 'meta'));
  const entries = journal.entries.slice(0, end);
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  return folder;
}

/** Runs every statement of a migration SQL file again in one transaction, as the migrator does. */
export async function rerunMigration(pool: FixturePool, file: string): Promise<void> {
  const statements = readFileSync(join(MIGRATIONS_FOLDER, file), 'utf8')
    .split('--> statement-breakpoint')
    .filter((statement) => statement.trim().length > 0);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of statements) {
      await client.query(statement);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Seeds a published v1 workflow definition for a scope. */
export async function seedWorkflow(
  pool: FixturePool,
  scope: MigrationScope,
  key: string,
  name: string,
  spec: unknown = { documentType: key, steps: [], rules: [], distinctApprovers: true },
): Promise<void> {
  await inFixtureTx(pool, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, $4, $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, key, name],
    );
    const definitionId = rows[0]?.id;
    if (definitionId === undefined) throw new Error(`workflow ${key} insert returned no row`);
    const version = await client.query<{ id: string }>(
      `INSERT INTO app.workflow_versions
         (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
       VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now(), NULL) RETURNING id`,
      [scope.tenantId, scope.organizationId, definitionId, JSON.stringify(spec)],
    );
    const versionId = version.rows[0]?.id;
    if (versionId === undefined) throw new Error(`workflow ${key} version insert returned no row`);
    await client.query(
      'UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2',
      [versionId, definitionId],
    );
  });
}

/** Returns published workflow rows for `keys` in a scope, ordered by key then version. */
export async function publishedWorkflows(
  pool: Pick<Pool, 'query'>,
  scope: MigrationScope,
  keys: readonly string[],
): Promise<PublishedWorkflowRow[]> {
  const { rows } = await pool.query<PublishedWorkflowRow>(
    `SELECT d.key, d.name, d.document_type, v.version, v.status, v.spec,
            d.current_version_id = v.id AS current
       FROM app.workflow_definitions d
       JOIN app.workflow_versions v ON v.definition_id = d.id
      WHERE d.tenant_id = $1 AND d.organization_id = $2
        AND d.key = ANY($3::text[])
      ORDER BY d.key, v.version`,
    [scope.tenantId, scope.organizationId, [...keys]],
  );
  return rows;
}

/** Counts all workflow_definitions rows in a scope. */
export async function workflowDefinitionCount(
  pool: Pick<Pool, 'query'>,
  scope: MigrationScope,
): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM app.workflow_definitions
      WHERE tenant_id = $1 AND organization_id = $2`,
    [scope.tenantId, scope.organizationId],
  );
  return rows[0]?.count ?? 0;
}
