// The document owner policy of a contract version (owner type `contract_version`, owner id = the version id), C14.
// - No user attaches a file to a version in this unit (canAttach is false; C16 widens it for the signed copy).
// - The only job allowed to add a generated file is the contract render job, and only to a version that left draft:
//   the PDF is of exactly the content that was submitted.
// Both tables have the tenant row rule, and DocumentsService calls resource() with no transaction, so every read
// runs on the passed transaction or in its own read-only withTx with the tenant and entity filter (R-07).
import { contracts, contractVersions } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../platform/authz/can';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import { type Actor, READ_ONLY, systemActor, type TxScope, withTx } from '../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../platform/documents/documents.ports';

export const CONTRACT_VERSION_OWNER_TYPE = 'contract_version';
/** The job name (after the `system:` prefix of the actor id) that may add the rendered PDF. */
export const CONTRACT_RENDER_JOB_PREFIX = 'contract-render';

/** Version statuses whose content may still change, so no PDF of them is made. */
const NOT_RENDERABLE: ReadonlySet<string> = new Set(['draft', 'returned', 'discarded']);

interface Head {
  status: string;
  ownerUserId: string;
  departmentId: string | null;
  customerPartyId: string | null;
}

export class ContractVersionOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = CONTRACT_VERSION_OWNER_TYPE;
  readonly readPermission = 'contract.read';
  // contract.read alone: a documents.read grant must not open a contract PDF outside the contract's own scope.
  readonly readPermissionOnly = true;
  readonly uploadPermission = ['contract.draft', 'contract.sign'] as const;

  constructor(private readonly db: Db) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.head(scope, ownerId);
    if (head === undefined) return null;
    return {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerUserId: head.ownerUserId,
      departmentId: head.departmentId,
      customerPartyId: head.customerPartyId,
      sodUserIds: [],
    };
  }

  /** A signed copy may be attached while its approved version is waiting for the upload to be recorded. */
  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.head(scope, ownerId, tx);
    return head !== undefined && head.status === 'approved';
  }

  /** The render job, and only on a version that left draft. Every other system actor is refused. */
  async allowsSystemActor(
    scope: TxScope,
    ownerId: string,
    actor: Pick<Actor, 'kind' | 'id'>,
    tx?: DbTransaction,
  ): Promise<boolean> {
    if (actor.kind !== 'system') return false;
    const head = await this.head(scope, ownerId, tx);
    if (head === undefined) return false;
    if (actor.id.startsWith(`system:${CONTRACT_RENDER_JOB_PREFIX}`))
      return !NOT_RENDERABLE.has(head.status);
    return actor.id.startsWith('system:contract-signing') && head.status === 'signed';
  }

  /** The version in this tenant and entity with its contract's owner, on `tx` or in its own read-only transaction. */
  private head(scope: TxScope, versionId: string, tx?: DbTransaction): Promise<Head | undefined> {
    const read = async (t: DbTransaction) => {
      const [row] = await t
        .select({
          status: contractVersions.status,
          ownerUserId: contracts.ownerUserId,
          departmentId: contracts.departmentId,
          customerPartyId: contracts.customerPartyId,
        })
        .from(contractVersions)
        .innerJoin(
          contracts,
          and(
            eq(contracts.tenantId, contractVersions.tenantId),
            eq(contracts.organizationId, contractVersions.organizationId),
            eq(contracts.id, contractVersions.contractId),
          ),
        )
        .where(
          and(
            eq(contractVersions.tenantId, scope.tenantId),
            eq(contractVersions.organizationId, scope.organizationId),
            eq(contractVersions.id, versionId),
          ),
        )
        .limit(1);
      return row;
    };
    if (tx !== undefined) return read(tx);
    return withTx(this.db, scope, systemActor('contract-version-policy'), read, READ_ONLY);
  }
}
