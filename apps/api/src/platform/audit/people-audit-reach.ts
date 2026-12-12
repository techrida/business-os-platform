// Loads the PeopleAuditReach of one caller (P7, H04): their own employee ids and their direct reports' today. Reads
// RLS tables, so it takes the caller's transaction (a bare db read returns no rows).
import type { Principal } from '../authz/principal';
import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import type { PeopleAuditReach } from './people-redaction';

/**
 * The caller's own employee ids and today's functional direct reports (P7, H04, section 8g). Skeleton only: the
 * body lands in the next step; until then an audit read that needs a reach fails loudly rather than widening
 * silently.
 */
export function loadPeopleAuditReach(
  _tx: DbTransaction,
  _scope: TxScope,
  _principal: Principal | undefined,
): Promise<PeopleAuditReach> {
  return Promise.reject(new Error('not implemented'));
}
