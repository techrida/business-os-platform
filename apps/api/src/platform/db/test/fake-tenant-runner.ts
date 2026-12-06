// A TenantRunner for unit tests: forEachTenant visits a fixed list of tenants, each inside that tenant's scope, as the
// real one does; runInTenant runs withTx on a given database, or calls the callback with a given fake transaction.
import type { Db, DbTransaction } from '../db.module';
import type { TenantRunner, TenantSweepResult } from '../tenant-run';
import { runWithTenantScope } from '../tenant-scope';
import { type Actor, type TxOptions, type TxScope, systemActor, withTx } from '../tx';

export const FAKE_SCOPE_A: TxScope = {
  tenantId: '00000000-0000-4000-8000-00000000000a',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
};
export const FAKE_SCOPE_B: TxScope = {
  tenantId: '00000000-0000-4000-8000-00000000000b',
  organizationId: '00000000-0000-4000-8000-0000000000b1',
};

export interface FakeTenantRunnerOptions {
  /** Tenants forEachTenant visits, in this order. Default `[FAKE_SCOPE_A]`. */
  scopes?: readonly TxScope[];
  /** When set, runInTenant runs `withTx` on this database inside the tenant's scope. */
  db?: Db;
  /** When set and `db` is not, runInTenant calls `fn` with this object as the transaction. */
  tx?: unknown;
  /** Tenants with no default entity that forEachTenant reports in `missing` and never visits. Default none. */
  missing?: readonly string[];
}

export interface FakeTenantRunner {
  runner: TenantRunner;
  /** The `job` argument of every forEachTenant call, in order. */
  jobs: string[];
  /** One entry per runInTenant call, in order. */
  runs: { scope: TxScope; actor: Actor; options: TxOptions | undefined }[];
}

export function fakeTenantRunner(options: FakeTenantRunnerOptions = {}): FakeTenantRunner {
  const scopes = options.scopes ?? [FAKE_SCOPE_A];
  const jobs: string[] = [];
  const runs: FakeTenantRunner['runs'] = [];

  const forEachTenant = async (
    job: string,
    fn: (scope: TxScope, actor: Actor) => Promise<void>,
  ): Promise<TenantSweepResult> => {
    jobs.push(job);
    const failed: { tenantId: string; message: string }[] = [];
    for (const scope of scopes) {
      try {
        await runWithTenantScope(scope.tenantId, () => fn(scope, systemActor(job)));
      } catch (e) {
        failed.push({
          tenantId: scope.tenantId,
          message: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return { tenants: scopes.length, failed, missing: [...(options.missing ?? [])] };
  };

  const runInTenant = <T>(
    scope: TxScope,
    actor: Actor,
    fn: (tx: DbTransaction) => Promise<T>,
    opts?: TxOptions,
  ): Promise<T> => {
    runs.push({ scope, actor, options: opts });
    const { db } = options;
    if (db !== undefined) {
      return runWithTenantScope(scope.tenantId, () => withTx(db, scope, actor, fn, opts));
    }
    if ('tx' in options) {
      return runWithTenantScope(scope.tenantId, () => fn(options.tx as DbTransaction));
    }
    throw new Error('fakeTenantRunner: runInTenant needs db or tx');
  };

  return { runner: { forEachTenant, runInTenant } as unknown as TenantRunner, jobs, runs };
}
