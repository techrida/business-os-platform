import { contracts, contractVersions, salesOrderEvidence, scoped } from '@bos/db';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';

/** The signed copy of a contract made from this accepted quotation version, if any. */
export interface SignedContractOfVersion {
  contractId: string;
  documentId: string;
}

export function signedContractOfVersion(
  tx: DbTransaction,
  scope: TxScope,
  quotationVersionId: string,
  lock: boolean,
): Promise<SignedContractOfVersion | null> {
  return (async () => {
    const [row] = await tx
      .select({ id: contracts.id, signedCopyDocumentId: contractVersions.signedCopyDocumentId })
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
        scoped(scope).where(
          contractVersions,
          and(
            eq(contractVersions.quotationVersionId, quotationVersionId),
            eq(contractVersions.status, 'signed'),
            isNotNull(contractVersions.signedCopyDocumentId),
            inArray(contracts.status, ['draft', 'active', 'expired']),
          ),
        ),
      )
      .orderBy(desc(contractVersions.versionNo))
      .limit(1);

    if (row === undefined) return null;
    if (lock) {
      await tx
        .select({ id: contracts.id })
        .from(contracts)
        .where(scoped(scope).where(contracts, eq(contracts.id, row.id)))
        .for('update');
    }
    if (row.signedCopyDocumentId === null) return null;
    return { contractId: row.id, documentId: row.signedCopyDocumentId };
  })();
}

export function fileSystemContractEvidence(
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  input: { salesOrderId: string; documentId: string; contractId: string; requestId: string | null },
): Promise<{ created: boolean }> {
  void actor;
  return (async () => {
    const rows = await tx
      .insert(salesOrderEvidence)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        salesOrderId: input.salesOrderId,
        evidenceKind: 'contract',
        documentId: input.documentId,
        createdBy: null,
      })
      .onConflictDoNothing({
        target: [
          salesOrderEvidence.tenantId,
          salesOrderEvidence.organizationId,
          salesOrderEvidence.salesOrderId,
          salesOrderEvidence.documentId,
        ],
      })
      .returning({ id: salesOrderEvidence.id });

    await tx
      .update(contracts)
      .set({
        salesOrderId: input.salesOrderId,
        updatedAt: new Date(),
        version: sql`${contracts.version} + 1`,
      })
      .where(
        scoped(scope).where(
          contracts,
          and(eq(contracts.id, input.contractId), isNull(contracts.salesOrderId)),
        ),
      );

    return { created: rows.length === 1 };
  })();
}
