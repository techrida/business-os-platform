// Dedicated client for the isolated `bos_diag` database.
// Refuses to connect to any database not named `bos_diag` (or ending in `_diag`),
// so diagnostics traffic and DDL can never touch the business `bos` database.
import { Pool, type PoolConfig } from 'pg';

export const DIAG_WRITER_MAX_CONNECTIONS = 2;
export const DIAG_READER_MAX_CONNECTIONS = 1;
export const DIAG_STATEMENT_TIMEOUT_MS = 200;
export const DIAG_CONNECT_TIMEOUT_MS = 1_500;

export function assertDiagDatabaseUrl(connectionString: string): string {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error('DIAG_DATABASE_URL must be a valid postgres:// URL');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DIAG_DATABASE_URL must use postgres:// or postgresql://');
  }
  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (dbName !== 'bos_diag' && !dbName.endsWith('_diag')) {
    throw new Error(
      `Refusing diagnostics connection to database "${dbName || '(empty)'}": expected bos_diag or *_diag`,
    );
  }
  return dbName;
}

export interface DiagPoolHandle {
  pool: Pool;
  dbName: string;
  close: () => Promise<void>;
}

export function createDiagPool(
  connectionString: string,
  role: 'writer' | 'reader' | 'migrate' = 'writer',
  overrides: Omit<PoolConfig, 'connectionString'> = {},
): DiagPoolHandle {
  const dbName = assertDiagDatabaseUrl(connectionString);
  const max =
    role === 'writer'
      ? DIAG_WRITER_MAX_CONNECTIONS
      : role === 'reader'
        ? DIAG_READER_MAX_CONNECTIONS
        : 1;
  const statementTimeout = role === 'migrate' ? 15_000 : DIAG_STATEMENT_TIMEOUT_MS;
  const pool = new Pool({
    connectionString,
    max,
    connectionTimeoutMillis: DIAG_CONNECT_TIMEOUT_MS,
    idleTimeoutMillis: 60_000,
    statement_timeout: statementTimeout,
    query_timeout: statementTimeout + 1_000,
    ...overrides,
  });
  return {
    pool,
    dbName,
    close: () => pool.end(),
  };
}
