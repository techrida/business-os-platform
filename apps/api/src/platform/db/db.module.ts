import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import { createDb, organizations, runtimePoolOptions, tenants, warmPool } from '@bos/db';
import { and, asc, eq } from 'drizzle-orm';
import { type NodePgDatabase, drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { CoreConfig } from '../config/config';
import { MetricsService } from '../obs/metrics.service';
import { type Actor, type TxOptions, type TxScope, systemActor, withTx } from './tx';
import { SYSTEM_DB, SYSTEM_POOL, type SystemDb } from './system-db';
import {
  TenantScopeMissingError,
  resolveTenantScope,
  runUnscoped,
  runWithTenantScope,
  scopedBeginSql,
} from './tenant-scope';
import { configureTx, setTxObserver } from './tx-settings';

/** The raw `pg.Pool`. Use it for health checks and anything drizzle cannot express. */
export const PG_POOL = Symbol('PG_POOL');
/** The drizzle database. Inject with `@Inject(DB) private readonly db: Db`. */
export const DB = Symbol('DB');

export type Db = NodePgDatabase;
/** The `tx` object drizzle hands to a transaction callback. */
export type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Runs `fn` in one transaction: commit if it resolves, roll back if it throws.
 * A thin wrapper so callers never touch the pool and P1 can add tenant-scoping (SET LOCAL) in one place.
 */
export function inTransaction<T>(db: Db, fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}

/**
 * pg-pool listens for errors only on idle clients. A checked-out client that the server ends while no
 * query runs (idle_in_transaction_session_timeout, an admin kill, a restart) emits 'error' with no
 * listener, which would crash the process. With this listener the error is logged, the client's next
 * query fails, the transaction rejects and the pool discards the client on release.
 */
export function guardClientErrors(pool: Pool): void {
  const logger = new Logger('PgPool');
  pool.on('connect', (client) => {
    client.on('error', (error: Error & { code?: string }) =>
      logger.error(`client error${error.code ? ` (${error.code})` : ''}: ${error.message}`),
    );
  });
}

/** The pool drizzle gets for DB: a bare statement runs in its own short transaction with the tenant set. */
export function tenantScopedPool(pool: Pool): Pool {
  return new Proxy(pool, {
    get(target, prop) {
      if (prop === 'query') return (...args: unknown[]) => scopedQuery(target, args);
      // Everything else is the real pool's, so `connect` (drizzle's transactions), `end`, `on` and the counters
      // behave as before, and `proxy instanceof Pool` stays true, which drizzle needs to keep a transaction on one connection.
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

/** pg's query has many overloads; the proxy forwards drizzle's arguments unchanged. */
type AnyQuery = (...args: unknown[]) => Promise<unknown>;

async function scopedQuery(pool: Pool, args: unknown[]): Promise<unknown> {
  const decision = resolveTenantScope();
  if (decision.kind === 'pass') return (pool.query.bind(pool) as AnyQuery)(...args);
  if (decision.kind === 'missing') throw new TenantScopeMissingError();
  // Built before a connection is taken, so a bad id takes none.
  const begin = scopedBeginSql(decision.tenantId);
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query(begin);
    const result: unknown = await (client.query.bind(client) as AnyQuery)(...args);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    failed = true;
    // Unchanged, so dbBusyKindOf (busy.ts) still sees the original SQLSTATE.
    throw error;
  } finally {
    // A connection that failed mid-transaction is destroyed, not reused.
    client.release(failed);
  }
}

/** Feeds the pool counts and every withTx's timing to /metrics, where an ObsModule is loaded. */
@Injectable()
export class DbMetrics implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Optional()
    @Inject(MetricsService)
    private readonly metrics?: MetricsService,
  ) {}

  onModuleInit(): void {
    if (!this.metrics) return;
    this.metrics.observePool(this.pool);
    setTxObserver(this.metrics);
  }

  onApplicationShutdown(): void {
    if (this.metrics) setTxObserver(undefined);
  }
}

/** Connections opened at start and kept: the pool's `min` (runtimePoolOptions). */
const WARM_CONNECTIONS = 4;

/**
 * Warms the pool at start and closes it on shutdown, so the process can exit and Postgres sees clean
 * disconnects. The warm-up does not wait for the database: the boot goes on, and a database that is down
 * shows up on the first real query and on /health, as before.
 */
@Injectable()
export class PoolLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  onModuleInit(): void {
    void warmPool(this.pool, WARM_CONNECTIONS);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

/** Closes the system pool on shutdown, when it is a pool of its own (not the PG_POOL fallback). No warm-up. */
@Injectable()
export class SystemPoolLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(SYSTEM_POOL) private readonly systemPool: Pool,
    @Inject(PG_POOL) private readonly pool: Pool,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.systemPool !== this.pool) await this.systemPool.end();
  }
}

/** Every job payload carries these two fields. */
export interface TenantJobData {
  tenantId: string;
  organizationId: string;
}

export interface TenantSweepResult {
  /** Tenants the callback was called for, failed ones included. */
  tenants: number;
  failed: readonly { tenantId: string; message: string }[];
  /** Tenants with no default legal entity: never visited. Only the audit seal fails on them (X-T05). */
  missing: readonly string[];
}

/**
 * Background work in its tenant. A queue processor wraps its work in `runInTenant` with the `tenantId` and
 * `organizationId` of its payload; a sweep finds its work through `forEachTenant`. Import it from `./tenant-run`.
 * Defined here, next to the module that provides it, because `tx.ts` imports this file: a class in its own file
 * that this module imports would meet that cycle half-loaded.
 */
@Injectable()
export class TenantRunner {
  private readonly logger = new Logger(TenantRunner.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() @Inject(SYSTEM_DB) private readonly systemDb?: SystemDb,
  ) {}

  /** One job's work for one tenant. */
  runInTenant<T>(
    scope: TxScope,
    actor: Actor,
    fn: (tx: DbTransaction) => Promise<T>,
    options?: TxOptions,
  ): Promise<T> {
    return runWithTenantScope(scope.tenantId, () => withTx(this.db, scope, actor, fn, options));
  }

  /** A sweep: calls `fn` once per tenant, with that tenant's default legal entity and a system actor named `job`. */
  async forEachTenant(
    job: string,
    fn: (scope: TxScope, actor: Actor) => Promise<void>,
  ): Promise<TenantSweepResult> {
    // Cross-tenant on purpose: the work list is every tenant with its default entity, read outside any tenant's
    // transaction. A tenant without one comes back with a null entity and is reported in `missing`. Each tenant's work then runs in its own transaction through runInTenant.
    // Through SYSTEM_DB (bos_system skips row-level security). Unscoped, so the DB fallback is not handed the
    // tenant of an outer scope.
    const rows = await runUnscoped(
      'forEachTenant work list',
      async () =>
        await (this.systemDb ?? this.db)
          .select({
            tenantId: tenants.id,
            organizationId: organizations.id,
          })
          .from(tenants)
          .leftJoin(
            organizations,
            and(eq(organizations.tenantId, tenants.id), eq(organizations.isDefault, true)),
          )
          .orderBy(asc(tenants.id)),
    );

    let visited = 0;
    const failed: { tenantId: string; message: string }[] = [];
    const missing: string[] = [];
    for (const { tenantId, organizationId } of rows) {
      if (organizationId === null) {
        missing.push(tenantId);
        continue;
      }
      const scope = { tenantId, organizationId };
      const actor = systemActor(job);
      visited += 1;
      try {
        await runWithTenantScope(tenantId, () => fn(scope, actor));
      } catch (error) {
        // One tenant's failure must not stop the sweep for the others.
        const message = error instanceof Error ? error.message : String(error);
        failed.push({ tenantId, message });
        this.logger.error(
          `${job}: tenant ${tenantId} failed: ${message}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }
    return { tenants: visited, failed, missing };
  }
}

/**
 * Postgres connection from `DATABASE_URL` (the `bos_app` role, which has DML only: schema changes
 * go through the migrate job as `bos_owner`). Global so any module can inject `DB`.
 */
@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [CoreConfig],
      useFactory: (config: CoreConfig): Pool => {
        configureTx({
          lockTimeoutMs: config.DB_LOCK_TIMEOUT_MS,
          statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
          idleInTxTimeoutMs: config.DB_IDLE_IN_TX_TIMEOUT_MS,
        });
        // The one pool factory (packages/db client.ts): the same options for the API and the worker, with the
        // server-side statement limit that suits each (30 s, 120 s).
        const { pool } = createDb(
          config.DATABASE_URL,
          runtimePoolOptions(config.DB_POOL_STATEMENT_TIMEOUT_MS),
        );
        // An idle client dropping (Postgres restart) emits 'error' on the pool; unhandled it
        // would crash the process. The pool replaces the client on its own.
        pool.on('error', (error) =>
          new Logger('PgPool').error(`idle client error: ${error.message}`),
        );
        guardClientErrors(pool);
        return pool;
      },
    },
    {
      provide: DB,
      inject: [PG_POOL],
      useFactory: (pool: Pool): Db => drizzle({ client: tenantScopedPool(pool) }),
    },
    {
      provide: SYSTEM_POOL,
      inject: [CoreConfig, PG_POOL],
      useFactory: (config: CoreConfig, appPool: Pool): Pool => {
        if (config.DATABASE_SYSTEM_URL) {
          const { pool } = createDb(config.DATABASE_SYSTEM_URL, {
            ...runtimePoolOptions(config.DB_POOL_STATEMENT_TIMEOUT_MS),
            max: 2,
            min: 0,
          });
          pool.on('error', (error) =>
            new Logger('PgPool').error(`idle client error: ${error.message}`),
          );
          guardClientErrors(pool);
          return pool;
        }
        // Without bos_system the cross-tenant reads run as bos_app with no tenant and find no rows under row-level
        // security, so sign-in, the sweeps and the user mirror would quietly see nothing. Unit tests compile modules
        // without a database role; a dev may opt in by name. Every launcher (compose, QA, e2e, .env) sets the URL.
        const fallback =
          config.NODE_ENV === 'test' ||
          (config.NODE_ENV === 'development' && config.DATABASE_SYSTEM_FALLBACK === 'app');
        if (!fallback) throw new Error('DATABASE_SYSTEM_URL is not set');
        return appPool;
      },
    },
    {
      provide: SYSTEM_DB,
      inject: [SYSTEM_POOL],
      // Not wrapped by tenantScopedPool: these reads are cross-tenant on purpose.
      useFactory: (pool: Pool): SystemDb => drizzle({ client: pool }),
    },
    SystemPoolLifecycle,
    PoolLifecycle,
    DbMetrics,
    TenantRunner,
  ],
  exports: [PG_POOL, DB, SYSTEM_DB, TenantRunner],
})
export class DbModule {}
