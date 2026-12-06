// The `contract` comment subject (US-113, units C01 and C15): comments on a contract follow its `contract.read` reach.
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';

export class ContractCommentSubject implements CommentSubject {
  readonly type = 'contract';

  read(_tx: DbTransaction, _principal: Principal, _id: string): Promise<boolean> {
    throw new Error('not implemented');
  }

  label(_tx: DbTransaction, _scope: TxScope, _id: string): Promise<string> {
    throw new Error('not implemented');
  }

  ownerUserId(_tx: DbTransaction, _scope: TxScope, _id: string): Promise<string | null> {
    throw new Error('not implemented');
  }

  link(id: string): string {
    return `/contracts/${id}`;
  }
}
