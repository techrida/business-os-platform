import type { TxScope } from '../../../platform/db/tx';
import type { DbTransaction } from '../../../platform/db/db.module';

/** Outstanding per advance: advances with no ledger entry are absent. */
export async function outstandingByAdvance(
  _tx: DbTransaction,
  _scope: TxScope,
  _filter: { advanceIds?: readonly string[]; asOf?: string; employeeId?: string },
): Promise<Map<string, string>> {
  throw new Error('not implemented');
}
