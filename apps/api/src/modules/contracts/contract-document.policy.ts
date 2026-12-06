// The document owner policy of a contract version (owner type `contract_version`, owner id = the version id), C14.
// - No user attaches a file to a version in this unit (canAttach is false; C16 widens it for the signed copy).
// - The only job allowed to add a generated file is the contract render job, and only to a version that left draft:
//   the PDF is of exactly the content that was submitted.
// Both tables have the tenant row rule, and DocumentsService calls resource() with no transaction, so every read
// runs on the passed transaction or in its own read-only withTx with the tenant and entity filter (R-07).
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { ResourceRef } from '../../platform/authz/can';
import type { Actor, TxScope } from '../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../platform/documents/documents.ports';

export const CONTRACT_VERSION_OWNER_TYPE = 'contract_version';
/** The job name (after the `system:` prefix of the actor id) that may add the rendered PDF. */
export const CONTRACT_RENDER_JOB_PREFIX = 'contract-render';

export class ContractVersionOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = CONTRACT_VERSION_OWNER_TYPE;
  readonly readPermission = 'contract.read';
  readonly uploadPermission = 'contract.draft';

  constructor(private readonly db: Db) {}

  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    throw new Error('not implemented');
  }

  canAttach(_scope: TxScope, _ownerId: string, _tx?: DbTransaction): Promise<boolean> {
    throw new Error('not implemented');
  }

  allowsSystemActor(
    _scope: TxScope,
    _ownerId: string,
    _actor: Pick<Actor, 'kind' | 'id'>,
    _tx?: DbTransaction,
  ): Promise<boolean> {
    throw new Error('not implemented');
  }
}
