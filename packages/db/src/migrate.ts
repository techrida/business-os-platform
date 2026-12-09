// Applies the SQL files in packages/db/migrations, in the order of migrations/meta/_journal.json.
//
//   node packages/db/dist/migrate.js        (the `migrate` service in compose; reads DATABASE_MIGRATE_URL)
//
// Safe to run any number of times: Drizzle records what it applied in drizzle.__drizzle_migrations and only
// applies files whose content hashes are not recorded, including older phase additions.
// Then runs the index files of packages/db/migrations-concurrent outside any transaction (migrate-concurrent.ts).
import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readMigrationFiles } from 'drizzle-orm/migrator';
import { z } from 'zod';

import { createDb } from './client.js';
import { concurrentFolderFor, runConcurrentIndexes } from './migrate-concurrent.js';
import {
  type SystemRoleProbeResult,
  pendingTenantPolicyMigrations,
  probeSystemRole,
} from './system-role.js';

/**
 * `../migrations` is correct from both src/migrate.ts and dist/migrate.js, because src and dist are
 * siblings inside packages/db. That is why the compose `migrate` service can run the built file.
 */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

/** How long a statement of the migration transaction may wait for a lock: 30 s, then SQLSTATE 55P03. */
export const MIGRATION_LOCK_TIMEOUT_MS = 30_000;

export interface RunMigrationsOptions {
  /** Lock wait limit for the whole migration transaction, the wait for the runner's own advisory lock included. */
  lockTimeoutMs?: number;
  /**
   * The concurrent index folder (`packages/db/migrations-concurrent/`), run after the main transaction commits. Null
   * runs none. Default: the real folder when `migrationsFolder` is the real one, else none.
   */
  concurrentFolder?: string | null;
}

/** Connects as the given role (it must be able to create schemas: bos_owner) and applies pending migrations. */
export async function runMigrations(
  connectionString: string,
  migrationsFolder = MIGRATIONS_FOLDER,
  options: RunMigrationsOptions = {},
): Promise<void> {
  const { pool, close } = createDb(connectionString, { max: 1 });
  try {
    const migrations = readMigrationFiles({ migrationsFolder });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // A lock wait ends in 55P03 instead of freezing the upgrade. Set before the advisory lock, so a second runner gives up too.
      await client.query("SELECT set_config('lock_timeout', $1, true)", [
        `${options.lockTimeoutMs ?? MIGRATION_LOCK_TIMEOUT_MS}ms`,
      ]);
      // Serialize all phase runners before reading the shared ledger.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('bos:migrations'))");
      await client.query('CREATE SCHEMA IF NOT EXISTS drizzle');
      await client.query(`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
        id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint
      )`);
      const applied = await client.query<{ hash: string }>(
        'SELECT hash FROM drizzle.__drizzle_migrations',
      );
      const hashes = new Set(applied.rows.map((row) => row.hash));
      const knownHashes = new Set(migrations.map((migration) => migration.hash));
      if ([...hashes].some((hash) => !knownHashes.has(hash))) {
        throw new Error(
          'Migration ledger contains an unknown applied SQL hash; use the complete matching phase source and restore any modified migration files before retrying',
        );
      }
      // Phase branches can introduce older timestamps. A timestamp is ordering metadata,
      // not evidence that a particular SQL file was applied. Preserve all recorded hashes.
      for (const migration of migrations) {
        if (hashes.has(migration.hash)) continue;
        for (const statement of migration.sql) await client.query(statement);
        await client.query(
          'INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)',
          [migration.hash, migration.folderMillis],
        );
        hashes.add(migration.hash);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    // Only after COMMIT: PostgreSQL refuses CREATE INDEX CONCURRENTLY inside a transaction block. The pool's one
    // connection was released above, so the lane gets it.
    const laneFolder = concurrentFolderFor(migrationsFolder, options.concurrentFolder);
    if (laneFolder !== null) {
      await runConcurrentIndexes(
        pool,
        laneFolder,
        options.lockTimeoutMs ?? MIGRATION_LOCK_TIMEOUT_MS,
      );
    }
  } finally {
    await close();
  }
}

/**
 * Before a tenant-policy migration, proves the bos_system role: once a policy is on, the cross-tenant lookups only
 * work through that role. Nothing is applied when this refuses.
 */
export async function probeBeforeMigrate(
  ownerUrl: string,
  systemUrl: string | undefined,
  migrationsFolder?: string,
): Promise<
  | { ok: true }
  | {
      ok: false;
      reason: string;
      failures: SystemRoleProbeResult['failures'];
      pending: readonly string[];
    }
> {
  const pending = await pendingTenantPolicyMigrations(ownerUrl, migrationsFolder);
  if (pending.length === 0) return { ok: true };
  if (!systemUrl) {
    return { ok: false, reason: 'DATABASE_SYSTEM_URL is not set', failures: [], pending };
  }
  const probe = await probeSystemRole(systemUrl, ownerUrl);
  if (!probe.ok) {
    return { ok: false, reason: 'a check failed', failures: probe.failures, pending };
  }
  return { ok: true };
}

async function main(): Promise<void> {
  const env = z.object({ DATABASE_MIGRATE_URL: z.string().min(1) }).safeParse(process.env);
  if (!env.success) {
    // Only the variable name is printed; the value would hold a password.
    console.error(JSON.stringify({ level: 'error', msg: 'DATABASE_MIGRATE_URL is not set' }));
    process.exitCode = 1;
    return;
  }
  try {
    const probe = await probeBeforeMigrate(
      env.data.DATABASE_MIGRATE_URL,
      process.env['DATABASE_SYSTEM_URL'],
    );
    if (!probe.ok) {
      // Check names and fixed details only, never a connection string.
      const { pending } = probe;
      console.error(
        JSON.stringify(
          probe.failures.length === 0
            ? { level: 'error', msg: 'system role probe failed', reason: probe.reason, pending }
            : {
                level: 'error',
                msg: 'system role probe failed',
                failures: probe.failures,
                pending,
              },
        ),
      );
      process.exitCode = 1;
      return;
    }
    await runMigrations(env.data.DATABASE_MIGRATE_URL);
    console.log(JSON.stringify({ level: 'info', msg: 'migrations applied' }));
  } catch (error) {
    // Print the message only. pg errors can echo connection details, so no stack and no error object.
    const reason = error instanceof Error ? error.message : 'unknown error';
    console.error(JSON.stringify({ level: 'error', msg: 'migration failed', reason }));
    process.exitCode = 1;
  }
}

/** True when this file is the program being run (node migrate.js), false when it is imported. */
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  void main();
}
