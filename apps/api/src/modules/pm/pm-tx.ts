// The PM write transaction. Migration 0224's lock-order rule: lock the project row before the first child
// write or audited write, and retry a deadlock victim (40P01). Postgres has rolled the victim back, so the
// whole callback runs again from the start; any other error is the caller's to see at once.
import { pgErrorCode } from '../../platform/db/busy';
import {
  type Actor,
  type Db,
  type DbTransaction,
  type TxOptions,
  type TxScope,
  withTx,
} from '../../platform/db/tx';

export const PM_TX_MAX_ATTEMPTS = 3;

export async function withPmTx<T>(
  db: Db,
  scope: TxScope,
  actor: Actor,
  fn: (tx: DbTransaction) => Promise<T>,
  options?: TxOptions,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await withTx(db, scope, actor, fn, options);
    } catch (error) {
      if (attempt >= PM_TX_MAX_ATTEMPTS || pgErrorCode(error) !== '40P01') throw error;
    }
  }
}
