import { SIGNATURE_IMAGE_MAX_BYTES } from '@bos/contracts';
import {
  CONTRACT_SIGNATURE_OPEN_STATUSES,
  contractSignatureRequests,
  contractSigners,
  contractVersions,
  contracts,
} from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { CounterpartyPrincipal } from '../../../platform/documents/documents.ports';
import { READ_ONLY, systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';

export const CONTRACT_SIGNER_OWNER_TYPE = 'contract_signer';

interface SignerHead {
  signerStatus: string;
  requestStatus: string;
  ownerUserId: string;
  departmentId: string | null;
  customerPartyId: string | null;
  tenantId: string;
  organizationId: string;
}

export class ContractSignerOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = CONTRACT_SIGNER_OWNER_TYPE;
  readonly uploadPermission = 'contract.sign';
  readonly readPermission = 'contract.read';
  readonly allowedMime = ['image/png'] as const;
  readonly maxBytes = SIGNATURE_IMAGE_MAX_BYTES;

  constructor(private readonly db: Db) {}

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.read(scope, undefined, (tx) => this.head(tx, scope, ownerId));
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

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.read(scope, tx, (reader) => this.head(reader, scope, ownerId));
    return head !== undefined && head.signerStatus === 'pending' && isOpen(head.requestStatus);
  }

  async allowsCounterparty(
    principal: CounterpartyPrincipal,
    ownerId: string,
    tx: DbTransaction,
  ): Promise<boolean> {
    const [head] = await tx
      .select({
        signerStatus: contractSigners.status,
        signerUserId: contractSigners.userId,
        requestStatus: contractSignatureRequests.status,
        customerPartyId: contracts.customerPartyId,
      })
      .from(contractSigners)
      .innerJoin(
        contractSignatureRequests,
        and(
          eq(contractSignatureRequests.tenantId, contractSigners.tenantId),
          eq(contractSignatureRequests.organizationId, contractSigners.organizationId),
          eq(contractSignatureRequests.id, contractSigners.requestId),
        ),
      )
      .innerJoin(
        contractVersions,
        and(
          eq(contractVersions.tenantId, contractSignatureRequests.tenantId),
          eq(contractVersions.organizationId, contractSignatureRequests.organizationId),
          eq(contractVersions.id, contractSignatureRequests.contractVersionId),
        ),
      )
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
          eq(contractSigners.tenantId, principal.tenantId),
          eq(contractSigners.organizationId, principal.organizationId),
          eq(contractSigners.id, ownerId),
        ),
      )
      .limit(1);
    return (
      head !== undefined &&
      head.signerUserId === principal.userId &&
      head.signerStatus === 'pending' &&
      isOpen(head.requestStatus) &&
      head.customerPartyId === principal.partyId
    );
  }

  private async read<T>(
    scope: TxScope,
    tx: DbTransaction | undefined,
    fn: (reader: DbTransaction) => Promise<T>,
  ): Promise<T> {
    if (tx !== undefined) return fn(tx);
    return withTx(this.db, scope, systemActor('contract-signer-policy'), fn, READ_ONLY);
  }

  private async head(
    tx: DbTransaction,
    scope: TxScope,
    signerId: string,
  ): Promise<SignerHead | undefined> {
    const [head] = await tx
      .select({
        signerStatus: contractSigners.status,
        requestStatus: contractSignatureRequests.status,
        ownerUserId: contracts.ownerUserId,
        departmentId: contracts.departmentId,
        customerPartyId: contracts.customerPartyId,
        tenantId: contractSigners.tenantId,
        organizationId: contractSigners.organizationId,
      })
      .from(contractSigners)
      .innerJoin(
        contractSignatureRequests,
        and(
          eq(contractSignatureRequests.tenantId, contractSigners.tenantId),
          eq(contractSignatureRequests.organizationId, contractSigners.organizationId),
          eq(contractSignatureRequests.id, contractSigners.requestId),
        ),
      )
      .innerJoin(
        contractVersions,
        and(
          eq(contractVersions.tenantId, contractSignatureRequests.tenantId),
          eq(contractVersions.organizationId, contractSignatureRequests.organizationId),
          eq(contractVersions.id, contractSignatureRequests.contractVersionId),
        ),
      )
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
          eq(contractSigners.tenantId, scope.tenantId),
          eq(contractSigners.organizationId, scope.organizationId),
          eq(contractSigners.id, signerId),
        ),
      )
      .limit(1);
    return head;
  }
}

function isOpen(status: string): boolean {
  return (CONTRACT_SIGNATURE_OPEN_STATUSES as readonly string[]).includes(status);
}
