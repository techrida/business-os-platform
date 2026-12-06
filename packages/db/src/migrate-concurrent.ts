// Runs the index files of packages/db/migrations-concurrent, one CREATE INDEX CONCURRENTLY each, after the main
// migration transaction commits (migrate.ts). PostgreSQL refuses a concurrent index build inside a transaction block,
// so these files cannot go in packages/db/migrations; built here, an index on a large table does not hold a write lock
// for the whole migration.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';

/** The concurrent index folder beside the main one; correct from src/ and dist/ alike (see MIGRATIONS_FOLDER). */
export const CONCURRENT_MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../migrations-concurrent', import.meta.url),
);

/** MIGRATIONS_FOLDER of migrate.ts, defined here too: importing it from migrate.ts would make an import cycle. */
const MAIN_MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

/** `NNNN_<index name>.sql`. */
export const CONCURRENT_INDEX_FILE = /^(\d{4})_([a-z0-9_]{1,59})\.sql$/;

/** The one statement a file may hold, on one or more lines, after its `--` comment lines are removed and the text is trimmed. */
export const CONCURRENT_INDEX_STATEMENT =
  /^CREATE INDEX CONCURRENTLY IF NOT EXISTS ([a-z0-9_]{1,59})\s+ON\s+([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s[^;]+;$/;

/** Session advisory lock key: one lane runner at a time. */
export const CONCURRENT_LOCK_KEY = 'bos:migrations-concurrent';

export interface ConcurrentIndex {
  /** File name, for example `0240_sales_orders_customer_created_idx.sql`. */
  file: string;
  /** The `NNNN` part as written, for example `0240`. */
  number: string;
  name: string;
  schema: string;
  table: string;
  /** The statement as it will run (comment lines removed, trimmed). */
  sql: string;
}

/** Reads and checks every `.sql` file of the folder, sorted by file name. A missing folder gives []. */
export function readConcurrentIndexes(folder: string): ConcurrentIndex[] {
  if (!existsSync(folder)) return [];
  const files = readdirSync(folder)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  return files.map((file) => {
    const fileMatch = CONCURRENT_INDEX_FILE.exec(file);
    if (!fileMatch) {
      throw new Error(`concurrent index file ${file}: the name must be NNNN_<index name>.sql`);
    }
    const number = fileMatch[1]!;
    const fileName = fileMatch[2]!;
    const sql = readFileSync(join(folder, file), 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .trim();
    const statement = CONCURRENT_INDEX_STATEMENT.exec(sql);
    if (!statement) {
      throw new Error(
        `concurrent index file ${file}: it must hold exactly one CREATE INDEX CONCURRENTLY IF NOT EXISTS <name> ON <schema>.<table> ...; statement`,
      );
    }
    const name = statement[1]!;
    const schema = statement[2]!;
    const table = statement[3]!;
    if (name !== fileName) {
      throw new Error(
        `concurrent index file ${file}: the index is named ${name}, the file says ${fileName}`,
      );
    }
    return { file, number, name, schema, table, sql };
  });
}

/**
 * Runs each index file outside any transaction, under a session advisory lock, with a session lock timeout. Drops an
 * invalid index of the same name first. Returns how many files ran.
 */
export async function runConcurrentIndexes(
  pool: Pool,
  folder: string,
  lockTimeoutMs: number,
): Promise<number> {
  const indexes = readConcurrentIndexes(folder);
  if (indexes.length === 0) return 0;
  const client = await pool.connect();
  try {
    // Session level: there is no transaction to scope it. The finally below resets it before the client goes back.
    await client.query("SELECT set_config('lock_timeout', $1, false)", [`${lockTimeoutMs}ms`]);
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [CONCURRENT_LOCK_KEY]);
    for (const index of indexes) {
      try {
        const { rows } = await client.query<{ indisvalid: boolean }>(
          'SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2',
          [index.schema, index.name],
        );
        // A failed concurrent build leaves an invalid index that IF NOT EXISTS would skip forever.
        // Both names passed the strict patterns above, so they are safe to place in the text.
        if (rows[0]?.indisvalid === false) {
          await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${index.schema}.${index.name}`);
        }
        await client.query(index.sql);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error';
        throw new Error(`concurrent index ${index.file} failed: ${message}`);
      }
    }
    return indexes.length;
  } finally {
    // Best effort: a broken connection drops its session lock and setting on its own.
    await client
      .query('SELECT pg_advisory_unlock(hashtext($1))', [CONCURRENT_LOCK_KEY])
      .catch(() => undefined);
    await client.query('RESET lock_timeout').catch(() => undefined);
    client.release();
  }
}

/**
 * Which concurrent folder `runMigrations` uses: the explicit option when given (null = none); else the real folder
 * when the main folder is the real one; else none (a test's temporary main folder never picks up the real indexes).
 */
export function concurrentFolderFor(
  migrationsFolder: string,
  explicit: string | null | undefined,
): string | null {
  if (explicit !== undefined) return explicit;
  return migrationsFolder === MAIN_MIGRATIONS_FOLDER ? CONCURRENT_MIGRATIONS_FOLDER : null;
}
