import { and, eq } from 'drizzle-orm';
import type { PgColumn, PgTable, SelectedFields } from 'drizzle-orm/pg-core';

import type { Db, DbTransaction } from '../db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../db/tx';

export type ScopedHeadTable = PgTable & {
  tenantId: PgColumn;
  organizationId: PgColumn;
  id: PgColumn;
};

export interface ScopedHeadLock {
  tx: DbTransaction;
  lock?: 'share' | undefined;
}

type ColumnValue<TCol> =
  TCol extends PgColumn<infer TData>
    ? TData['notNull'] extends true
      ? TData['data']
      : TData['data'] | null
    : never;

type SelectedRow<TColumns> = { [K in keyof TColumns]: ColumnValue<TColumns[K]> };

/**
 * Builds a tenant/organization-scoped head loader for document owner policies.
 * Reads on `lock.tx` (with `FOR SHARE` when `lock.lock === 'share'`), else opens a
 * `READ_ONLY` system-actor transaction under RLS.
 */
export function createScopedHeadLoader<TColumns extends Record<string, PgColumn>>(
  db: Db,
  table: ScopedHeadTable,
  columns: TColumns,
  actorName: string,
): (
  scope: TxScope,
  id: string,
  lock?: ScopedHeadLock,
) => Promise<SelectedRow<TColumns> | undefined> {
  const fields: SelectedFields = columns;
  const read = async (
    scope: TxScope,
    id: string,
    tx: DbTransaction,
    forShare: boolean,
  ): Promise<SelectedRow<TColumns> | undefined> => {
    const query = tx
      .select(fields)
      .from(table)
      .where(
        and(
          eq(table.tenantId, scope.tenantId),
          eq(table.organizationId, scope.organizationId),
          eq(table.id, id),
        ),
      )
      .limit(1);
    const [row] = forShare ? await query.for('share') : await query;
    return row as SelectedRow<TColumns> | undefined;
  };

  return (scope, id, lock) =>
    lock !== undefined
      ? read(scope, id, lock.tx, lock.lock === 'share')
      : withTx(db, scope, systemActor(actorName), (tx) => read(scope, id, tx, false), READ_ONLY);
}
