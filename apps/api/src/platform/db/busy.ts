import { DrizzleQueryError } from 'drizzle-orm/errors';

/**
 * Postgres refusals that mean "the database was busy, try the same request again": a deadlock victim
 * (40P01), a lock wait longer than `lock_timeout` (55P03) or a statement that ran longer than
 * `statement_timeout` (57014, query_canceled). The transaction was rolled back, so a retry with the same
 * idempotency key runs it afresh. Or the database could not be reached at all (refused, starting up, too many
 * connections, or the pool's connect timeout): nothing ran, so a retry is safe.
 */
export type DbBusyKind = 'deadlock' | 'lock_timeout' | 'statement_timeout' | 'unreachable';

const BUSY_CODES: Readonly<Record<string, DbBusyKind>> = {
  '40P01': 'deadlock',
  '55P03': 'lock_timeout',
  '57014': 'statement_timeout',
  '57P03': 'unreachable',
  '53300': 'unreachable',
};

const MAX_CAUSE_DEPTH = 5;

/**
 * pg-pool's error when no connection was handed out within connectionTimeoutMillis (5 s,
 * packages/db/src/client.ts:36); it has no code.
 */
const CONNECT_TIMEOUT_MESSAGE = 'timeout exceeded when trying to connect';

/**
 * Socket errors of a refused or unresolved database host. Any other client (fetch to ZITADEL, Valkey) fails with the
 * same codes, so they count only from the database path: the error itself, or wrapped by drizzle alone (R-85).
 */
const UNREACHABLE_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

function isDatabaseNetworkError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) return false;
    const { code } = current as { code?: unknown };
    if (typeof code === 'string') return UNREACHABLE_NETWORK_CODES.has(code);
    if (!(current instanceof DrizzleQueryError)) return false;
    current = current.cause;
  }
  return false;
}

/** The SQLSTATE of a pg error, also when drizzle wraps it (`DrizzleQueryError.cause`). */
export function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string') return code;
    current = cause;
  }
  return undefined;
}

export function dbBusyKindOf(error: unknown): DbBusyKind | undefined {
  const code = pgErrorCode(error);
  const kind = code === undefined ? undefined : BUSY_CODES[code];
  if (kind !== undefined) return kind;
  if (isDatabaseNetworkError(error)) return 'unreachable';
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    if (current instanceof Error && current.message === CONNECT_TIMEOUT_MESSAGE)
      return 'unreachable';
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Seconds a client should wait before retrying: a deadlock clears at once, a held lock may not. */
export const DB_BUSY_RETRY_AFTER_SECONDS: Readonly<Record<DbBusyKind, number>> = {
  deadlock: 1,
  lock_timeout: 2,
  statement_timeout: 5,
  unreachable: 5,
};

/** Runs `fn` again when it ended as a deadlock victim (40P01), at most `tries` runs in all; anything else is rethrown. */
export async function retryOnDeadlock<T>(
  fn: () => Promise<T>,
  opts: { tries?: number; onRetry?: (nextTry: number) => void } = {},
): Promise<T> {
  const tries = opts.tries ?? 3;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (dbBusyKindOf(error) === 'deadlock' && attempt < tries) {
        opts.onRetry?.(attempt + 1);
        continue;
      }
      throw error;
    }
  }
}
