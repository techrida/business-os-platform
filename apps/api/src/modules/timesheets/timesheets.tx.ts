// withTx with one retry policy for the timesheet writes. 0224's lock-order note: a caller that took the parent's
// lock out of order (or whose first audited write came first) can still lose a deadlock, Postgres aborts it with
// 40P01 and nothing invalid commits; the caller then runs the whole transaction again. The idempotency claim rolled
// back with it, so the rerun is a first run, not a replay.
import { pgErrorCode } from '../../platform/db/busy';
import {
  withTx,
  type Actor,
  type Db,
  type DbTransaction,
  type TxScope,
} from '../../platform/db/tx';

const DEADLOCK = '40P01';
const MAX_ATTEMPTS = 3;

export async function withTxRetryingDeadlock<T>(
  db: Db,
  scope: TxScope,
  actor: Actor,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await withTx(db, scope, actor, fn);
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || pgErrorCode(error) !== DEADLOCK) throw error;
    }
  }
}
