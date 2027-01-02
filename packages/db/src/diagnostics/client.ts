// Dedicated client for the isolated `bos_diag` database.
// The selection is fixed to the single `bos_diag` database so diagnostics traffic and DDL can never
// touch the business `bos` database, a test database or a differently named copy.
import { Pool, type PoolClient, type PoolConfig } from 'pg';

export const DIAG_DATABASE_NAME = 'bos_diag';
export const DIAG_WRITER_MAX_CONNECTIONS = 2;
export const DIAG_READER_MAX_CONNECTIONS = 1;
export const DIAG_STATEMENT_TIMEOUT_MS = 200;
export const DIAG_CONNECT_TIMEOUT_MS = 1_500;

export function assertDiagDatabaseUrl(connectionString: string): string {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new DiagConfigError('DIAG_DATABASE_URL must be a valid postgres:// URL');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new DiagConfigError('DIAG_DATABASE_URL must use postgres:// or postgresql://');
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    throw new DiagConfigError('DIAG_DATABASE_URL has an invalid encoded database name');
  }
  if (decodedPath !== `/${DIAG_DATABASE_NAME}`) {
    throw new DiagConfigError(
      `Refusing diagnostics connection: database selection is fixed to "${DIAG_DATABASE_NAME}"`,
    );
  }
  for (const key of parsed.searchParams.keys()) {
    if (key.toLowerCase() === 'database' || key.toLowerCase() === 'dbname') {
      throw new DiagConfigError('DIAG_DATABASE_URL must not override the fixed database selection');
    }
  }
  return DIAG_DATABASE_NAME;
}

export class DiagConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiagConfigError';
  }
}

export type DiagRoleAttributes = {
  role: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  ownsSchema: boolean;
  ownsTables: boolean;
  privilegedMembership: boolean;
};

/** Never echo raw pg exception strings; pg errors carry SQL, parameters or connection details. */
export function safeDiagError(error: unknown): string {
  if (error instanceof DiagConfigError) return error.message;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return `pg_error:${code}`;
  }
  return 'unexpected_error';
}

export function assertUnprivilegedDiagRole(info: DiagRoleAttributes): void {
  if (info.rolsuper) {
    throw new DiagConfigError('Refusing privileged diagnostics runtime role: superuser');
  }
  if (info.rolbypassrls) {
    throw new DiagConfigError('Refusing privileged diagnostics runtime role: BYPASSRLS');
  }
  if (info.rolcreatedb || info.rolcreaterole) {
    throw new DiagConfigError('Refusing privileged diagnostics runtime role: database/role creation');
  }
  if (info.ownsSchema || info.ownsTables) {
    throw new DiagConfigError('Refusing privileged diagnostics runtime role: owns diag schema objects');
  }
  if (info.privilegedMembership) {
    throw new DiagConfigError('Refusing privileged diagnostics runtime role: member of a privileged role');
  }
}

type RoleQueryable = {
  query: (text: string) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

const ROLE_SQL = `
  SELECT current_user AS role,
         r.rolsuper,
         r.rolbypassrls,
         r.rolcreatedb,
         r.rolcreaterole,
         EXISTS (
           SELECT 1 FROM pg_namespace n
           WHERE n.nspname = 'diag' AND n.nspowner = r.oid
         ) AS "ownsSchema",
         EXISTS (
           SELECT 1 FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'diag' AND c.relowner = r.oid
         ) AS "ownsTables",
         EXISTS (
           SELECT 1 FROM pg_roles p
           WHERE p.oid <> r.oid
             AND (p.rolsuper OR p.rolbypassrls OR p.rolcreatedb OR p.rolcreaterole)
             AND pg_has_role(current_user, p.oid, 'MEMBER')
         ) AS "privilegedMembership"
  FROM pg_roles r
  WHERE r.rolname = current_user
`;

/** Verifies the connected runtime role is a plain, non-owner, non-BYPASSRLS login role. */
export async function assertDiagRuntimeRole(client: RoleQueryable): Promise<void> {
  const res = await client.query(ROLE_SQL);
  const row = res.rows[0] as unknown as DiagRoleAttributes | undefined;
  if (!row) {
    throw new DiagConfigError('Unable to verify diagnostics runtime role attributes');
  }
  assertUnprivilegedDiagRole(row);
}

function guardRuntimeRole(pool: Pool): void {
  let verified = false;
  let verifying: Promise<void> | undefined;
  const originalConnect = pool.connect.bind(pool) as unknown as (...args: unknown[]) => unknown;

  const ensure = async (client: PoolClient): Promise<void> => {
    if (verified) return;
    if (!verifying) {
      verifying = assertDiagRuntimeRole(client as unknown as RoleQueryable)
        .then(() => {
          verified = true;
        })
        .finally(() => {
          verifying = undefined;
        });
    }
    await verifying;
  };

  const wrapped = (...args: unknown[]): unknown => {
    const maybeCallback = args[args.length - 1];
    if (typeof maybeCallback === 'function') {
      const callback = maybeCallback as (
        err: unknown,
        client?: PoolClient,
        done?: (err?: unknown) => void,
      ) => void;
      return originalConnect((err: unknown, client: PoolClient, done: (release?: unknown) => void) => {
        if (err) {
          callback(err);
          return;
        }
        ensure(client).then(
          () => callback(null, client, done),
          (guardErr: unknown) => {
            done(guardErr);
            callback(guardErr);
          },
        );
      });
    }
    const pending = originalConnect() as Promise<PoolClient>;
    return pending.then(async (client) => {
      try {
        await ensure(client);
        return client;
      } catch (err) {
        client.release();
        throw err;
      }
    });
  };
  (pool as unknown as { connect: (...args: unknown[]) => unknown }).connect = wrapped;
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
  // Idle client errors are emitted on the pool; without a listener they would crash the process.
  pool.on('error', () => {
    // Intentionally empty: never log connection details. The pool discards the broken client.
  });
  if (role !== 'migrate') {
    guardRuntimeRole(pool);
  }
  return {
    pool,
    dbName,
    close: () => pool.end(),
  };
}
