// Runs the index files of packages/db/migrations-concurrent, one CREATE INDEX CONCURRENTLY each, after the main
// migration transaction commits (migrate.ts). PostgreSQL refuses a concurrent index build inside a transaction block,
// so these files cannot go in packages/db/migrations; built here, an index on a large table does not hold a write lock
// for the whole migration.
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';

/** The concurrent index folder beside the main one; correct from src/ and dist/ alike (see MIGRATIONS_FOLDER). */
export const CONCURRENT_MIGRATIONS_FOLDER = fileURLToPath(
  new URL('../migrations-concurrent', import.meta.url),
);

/** `NNNN_<index name>.sql`. */
export const CONCURRENT_INDEX_FILE = /^(\d{4})_([a-z0-9_]{1,59})\.sql$/;

/** The one statement a file may hold, after its `--` comment lines are removed and the text is trimmed. */
export const CONCURRENT_INDEX_STATEMENT =
  /^CREATE INDEX CONCURRENTLY IF NOT EXISTS ([a-z0-9_]{1,59}) ON ([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s[^;]+;$/;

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
  void folder;
  throw new Error('not implemented');
}

/**
 * Runs each index file outside any transaction, under a session advisory lock, with a session lock timeout. Drops an
 * invalid index of the same name first. Returns how many files ran.
 */
export function runConcurrentIndexes(
  pool: Pool,
  folder: string,
  lockTimeoutMs: number,
): Promise<number> {
  void pool;
  void folder;
  void lockTimeoutMs;
  return Promise.reject(new Error('not implemented'));
}

/**
 * Which concurrent folder `runMigrations` uses: the explicit option when given (null = none); else the real folder
 * when the main folder is the real one; else none (a test's temporary main folder never picks up the real indexes).
 */
export function concurrentFolderFor(
  migrationsFolder: string,
  explicit: string | null | undefined,
): string | null {
  void migrationsFolder;
  void explicit;
  throw new Error('not implemented');
}
