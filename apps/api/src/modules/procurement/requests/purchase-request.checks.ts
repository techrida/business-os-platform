// Checks of a purchase request that need the database but no service state (unit S01), kept out of
// PurchaseRequestsService so its constructor (built by position in tests) does not change:
// - assertProjectForRequest: the project of a create or edit is a project of the acting entity the requester reads;
// - assertReadyToSubmit: no attached file is infected, an emergency request has clean emergency evidence, and the
//   entity has a published emergency review workflow.
import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';

export function assertProjectForRequest(
  _tx: DbTransaction,
  _scope: TxScope,
  _principal: Principal,
  _projectId: string | null | undefined,
): Promise<void> {
  throw new Error('not implemented');
}

export function assertReadyToSubmit(
  _tx: DbTransaction,
  _scope: TxScope,
  _pr: { id: string; isEmergency: boolean },
): Promise<void> {
  throw new Error('not implemented');
}
