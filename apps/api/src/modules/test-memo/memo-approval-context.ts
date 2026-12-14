import type { ApprovalContext } from '@bos/contracts';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';

export async function memoApprovalContext(
  _q: Db,
  _scope: TxScope,
  _request: { documentId: string },
  _viewer: Principal,
): Promise<ApprovalContext | null> {
  throw new Error('not implemented');
}
