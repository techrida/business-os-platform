import type { ContractDto, RecordSignedCopyBody } from '@bos/contracts';
import { contractVersions, documents, documentVersions } from '@bos/db';
import { and, eq, isNull } from 'drizzle-orm';

import type { AuditService } from '../../../platform/audit/audit.service';
import type { DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned } from '../../../platform/db/idempotency';
import type { Actor, TxScope } from '../../../platform/db/tx';
import type { Principal } from '../../../platform/authz/principal';
import type { ContractsService } from '../contracts.service';
import { CONTRACT_VERSION_OWNER_TYPE } from '../contract-document.policy';
import { badSignedCopy, notClean, versionNotApproved } from './esign.errors';
import type { ContractSignedHook } from './esign.adapter';

export interface SignedCopyUploadDeps {
  contracts: ContractsService;
  audit: AuditService;
  signedHook: ContractSignedHook | null;
}

export async function recordSignedCopy(
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  principal: Principal,
  deps: SignedCopyUploadDeps,
  contractId: string,
  versionId: string,
  body: RecordSignedCopyBody,
  now: Date,
): Promise<ContractDto> {
  const { contract, version } = await deps.contracts.loadForWrite(
    tx,
    principal,
    contractId,
    versionId,
    'contract.sign',
  );
  if (version === null || version.status !== 'approved') throw versionNotApproved();
  const [file] = await tx
    .select({ status: documentVersions.status })
    .from(documents)
    .innerJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
    .where(
      and(
        eq(documents.tenantId, scope.tenantId),
        eq(documents.organizationId, scope.organizationId),
        eq(documents.id, body.documentId),
        eq(documents.ownerType, CONTRACT_VERSION_OWNER_TYPE),
        eq(documents.ownerId, versionId),
        isNull(documents.removedAt),
        eq(documentVersions.tenantId, scope.tenantId),
        eq(documentVersions.organizationId, scope.organizationId),
      ),
    )
    .limit(1);
  if (!file || ['infected', 'rejected', 'scan_failed'].includes(file.status)) throw badSignedCopy();
  if (file.status === 'awaiting_content' || file.status === 'quarantined') throw notClean();
  if (file.status !== 'clean') throw badSignedCopy();

  await updateVersioned(tx, contractVersions, versionId, body.expectedVersion, {
    status: 'signed',
    signedAt: now,
    signedVia: 'upload',
    signedCopyDocumentId: body.documentId,
    updatedAt: now,
  });
  await deps.audit.record(tx, {
    action: 'contract_version.signed_copy_recorded',
    entityType: 'contract_versions',
    entityId: versionId,
    meta: { documentId: body.documentId, signedOn: body.signedOn, signerNames: body.signerNames },
  });
  await deps.signedHook?.onVersionSigned(tx, scope, actor, {
    contractId,
    versionId,
    documentId: body.documentId,
    signedVia: 'upload',
    requestId: null,
  });
  return deps.contracts.detailInTx(tx, principal, contract.id);
}
