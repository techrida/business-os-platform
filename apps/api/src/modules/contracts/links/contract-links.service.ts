import { Injectable } from '@nestjs/common';
import {
  contractVersions,
  contracts,
  documentVersions,
  documents,
  projects,
  quotationVersions,
  scoped,
} from '@bos/db';
import { and, desc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';

import { kathmanduDateString } from '@bos/locale';

import { AuditService } from '../../../platform/audit/audit.service';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { liveOrderOf } from '../../sales-orders/draft-order';
import { fileSystemContractEvidence } from '../../sales-orders/system-evidence';
import { applyContractStatus, nextContractStatus } from './contract-dates';
import { type ContractSignedHook } from '../esign/esign.adapter';
import { nextPendingSigner, openRequestOfVersion } from '../esign/sign-step';

@Injectable()
export class ContractLinksService implements ContractSignedHook {
  constructor(private readonly audit: AuditService) {}

  async onVersionSigned(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: {
      contractId: string;
      versionId: string;
      documentId: string;
      signedVia: 'in_app' | 'upload';
      requestId: string | null;
    },
  ): Promise<{ evidenceFiled: boolean }> {
    const now = new Date();
    const today = kathmanduDateString(now);
    const [contract] = await tx
      .select({
        id: contracts.id,
        number: contracts.number,
        status: contracts.status,
        quotationId: contracts.quotationId,
        effectiveFrom: contracts.effectiveFrom,
        effectiveTo: contracts.effectiveTo,
      })
      .from(contracts)
      .where(scoped(scope).where(contracts, eq(contracts.id, input.contractId)))
      .for('update');
    if (contract === undefined) {
      throw new Error(`contract ${input.contractId} not found for a signed version`);
    }

    const [version] = await tx
      .select({ quotationVersionId: contractVersions.quotationVersionId })
      .from(contractVersions)
      .where(
        scoped(scope).where(
          contractVersions,
          and(
            eq(contractVersions.id, input.versionId),
            eq(contractVersions.contractId, input.contractId),
          ),
        ),
      );
    if (version === undefined) {
      throw new Error(
        `contract version ${input.versionId} not found for contract ${input.contractId}`,
      );
    }

    if (contract.status === 'draft') {
      const to = nextContractStatus(
        {
          status: 'draft',
          effectiveFrom: contract.effectiveFrom,
          effectiveTo: contract.effectiveTo,
        },
        today,
      );
      if (to !== null) {
        await applyContractStatus(tx, scope, this.audit, {
          contractId: contract.id,
          from: 'draft',
          to,
          now,
          meta: { versionId: input.versionId, signedVia: input.signedVia },
        });
      }
    }

    if (contract.quotationId === null) return { evidenceFiled: false };
    const order = await liveOrderOf(tx, scope, contract.quotationId);
    if (order === undefined || order.quotationVersionId !== version.quotationVersionId) {
      return { evidenceFiled: false };
    }

    const filed = await fileSystemContractEvidence(tx, scope, actor, {
      salesOrderId: order.id,
      documentId: input.documentId,
      contractId: contract.id,
      requestId: input.requestId,
    });
    if (filed.created) {
      await this.audit.record(tx, {
        action: 'contract.evidence_filed',
        entityType: 'contracts',
        entityId: contract.id,
        after: {
          salesOrderId: order.id,
          documentId: input.documentId,
          signedVia: input.signedVia,
          requestId: input.requestId,
        },
      });
    }

    const linked = await tx
      .update(projects)
      .set({ contractId: contract.id, updatedAt: now })
      .where(
        scoped(scope).where(
          projects,
          and(
            eq(projects.salesOrderId, order.id),
            isNull(projects.contractId),
            ne(projects.status, 'cancelled'),
          ),
        ),
      )
      .returning({ id: projects.id });
    if (linked[0] !== undefined) {
      await linkProjectToContract(tx, scope, contract.id, linked[0].id);
    }
    return { evidenceFiled: filed.created };
  }

  async executedCopyFor(
    tx: DbTransaction,
    scope: TxScope,
    salesOrderId: string,
  ): Promise<{
    contractId: string;
    contractNumber: string;
    documentId: string;
    sha256Hex: string;
  } | null> {
    const [row] = await tx
      .select({
        contractId: contracts.id,
        contractNumber: contracts.number,
        documentId: contractVersions.signedCopyDocumentId,
      })
      .from(contracts)
      .innerJoin(
        contractVersions,
        and(
          eq(contractVersions.tenantId, contracts.tenantId),
          eq(contractVersions.organizationId, contracts.organizationId),
          eq(contractVersions.id, contracts.currentVersionId),
        ),
      )
      .where(
        and(
          scoped(scope).where(
            contracts,
            and(eq(contracts.salesOrderId, salesOrderId), ne(contracts.status, 'cancelled')),
          ),
          eq(contractVersions.status, 'signed'),
          isNotNull(contractVersions.signedCopyDocumentId),
        ),
      )
      .orderBy(desc(contracts.createdAt))
      .limit(1);
    if (row === undefined || row.documentId === null) return null;

    const [document] = await tx
      .select({ sha256: documentVersions.sha256 })
      .from(documents)
      .innerJoin(
        documentVersions,
        and(
          eq(documentVersions.tenantId, documents.tenantId),
          eq(documentVersions.organizationId, documents.organizationId),
          eq(documentVersions.id, documents.currentVersionId),
        ),
      )
      .where(scoped(scope).where(documents, eq(documents.id, row.documentId)))
      .limit(1);
    if (document === undefined || document.sha256 === null) return null;
    return {
      contractId: row.contractId,
      contractNumber: row.contractNumber,
      documentId: row.documentId,
      sha256Hex: document.sha256.toString('hex'),
    };
  }
}

/** The live contract linked to a sales order (set when its version was signed), or null. */
export async function orderContractOf(
  tx: DbTransaction,
  scope: TxScope,
  salesOrderId: string,
): Promise<{ id: string; number: string } | null> {
  const [row] = await tx
    .select({ id: contracts.id, number: contracts.number })
    .from(contracts)
    .where(
      scoped(scope).where(
        contracts,
        and(eq(contracts.salesOrderId, salesOrderId), ne(contracts.status, 'cancelled')),
      ),
    )
    .orderBy(desc(contracts.createdAt))
    .limit(1);
  return row ?? null;
}

/** Sets contracts.project_id once. */
export async function linkProjectToContract(
  tx: DbTransaction,
  scope: TxScope,
  contractId: string,
  projectId: string,
): Promise<void> {
  await tx
    .update(contracts)
    .set({ projectId, updatedAt: new Date(), version: sql`${contracts.version} + 1` })
    .where(
      scoped(scope).where(
        contracts,
        and(eq(contracts.id, contractId), isNull(contracts.projectId)),
      ),
    );
}

/** The contract of this quotation version the caller must sign now, or null (portal quotation page). */
export async function contractToSignFor(
  tx: DbTransaction,
  scope: TxScope,
  input: { quotationVersionId: string; partyId: string; userId: string },
): Promise<{ id: string; number: string } | null> {
  const [row] = await tx
    .select({
      id: contracts.id,
      number: contracts.number,
      currentVersionId: contracts.currentVersionId,
    })
    .from(contracts)
    .innerJoin(
      quotationVersions,
      and(
        eq(quotationVersions.tenantId, contracts.tenantId),
        eq(quotationVersions.organizationId, contracts.organizationId),
        eq(quotationVersions.quotationId, contracts.quotationId),
      ),
    )
    .where(
      scoped(scope).where(
        contracts,
        and(
          eq(quotationVersions.id, input.quotationVersionId),
          eq(contracts.customerPartyId, input.partyId),
          ne(contracts.status, 'cancelled'),
        ),
      ),
    )
    .limit(1);
  if (row === undefined || row.currentVersionId === null) return null;

  const request = await openRequestOfVersion(tx, scope, row.currentVersionId, false);
  if (request === undefined) return null;
  const next = await nextPendingSigner(tx, scope, request.id);
  return next?.userId === input.userId ? { id: row.id, number: row.number } : null;
}
