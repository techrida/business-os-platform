// The evidence files a customer uploaded in the portal (migration 0890, C28). Read by the evidence rule
// (evidence-state.ts), the portal view and the sales order's confirm; written by the portal accept and the portal
// add-evidence route. Runs inside the caller's transaction (the table has the tenant row rule).
import { type EvidenceKind, type PortalEvidenceInput } from '@bos/contracts';
import { quotationEvidenceFiles, scoped } from '@bos/db';
import { asc, eq } from 'drizzle-orm';

import { type DbTransaction } from '../../../platform/db/db.module';
import { type TxScope } from '../../../platform/db/tx';

export interface PortalEvidenceFile {
  documentId: string;
  kind: EvidenceKind;
  reference: string | null;
  evidenceDate: string | null;
}

/** The files of `versionId` in the acting entity, oldest first. */
export async function readPortalEvidenceFiles(
  tx: DbTransaction,
  scope: TxScope,
  versionId: string,
): Promise<PortalEvidenceFile[]> {
  return tx
    .select({
      documentId: quotationEvidenceFiles.documentId,
      kind: quotationEvidenceFiles.kind,
      reference: quotationEvidenceFiles.reference,
      evidenceDate: quotationEvidenceFiles.evidenceDate,
    })
    .from(quotationEvidenceFiles)
    .where(
      scoped(scope).where(quotationEvidenceFiles, eq(quotationEvidenceFiles.versionId, versionId)),
    )
    .orderBy(asc(quotationEvidenceFiles.createdAt), asc(quotationEvidenceFiles.id));
}

/** One row per file of `evidence`; a file already recorded for the version is left as it is. */
export async function insertPortalEvidenceFiles(
  tx: DbTransaction,
  scope: TxScope,
  input: { versionId: string; uploadedBy: string; evidence: readonly PortalEvidenceInput[] },
): Promise<void> {
  const rows = input.evidence.flatMap((item) =>
    item.documentIds.map((documentId) => ({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      versionId: input.versionId,
      documentId,
      kind: item.kind,
      reference: item.reference ?? null,
      evidenceDate: item.date ?? null,
      uploadedBy: input.uploadedBy,
    })),
  );
  if (rows.length === 0) return;
  await tx
    .insert(quotationEvidenceFiles)
    .values(rows)
    .onConflictDoNothing({
      target: [
        quotationEvidenceFiles.tenantId,
        quotationEvidenceFiles.versionId,
        quotationEvidenceFiles.documentId,
      ],
    });
}
