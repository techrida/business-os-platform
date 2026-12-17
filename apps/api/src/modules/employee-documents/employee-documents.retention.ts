// The employee-document file retention handler (P7 H07, section 8h, with the 12 December 2026 security correction):
// once the employee's exit_date is strictly before the cut-off, delete the stored bytes of every document of that
// employee, whatever its status or retention class. Before any storage I/O the kernel document must prove the
// reciprocal ownership the deletion acts on: same scope, owner type 'employee_document', owner id equal to this
// row's id, the exact stored document id, and versions that belong to that document. A pointer that does not hold
// together refuses the run before the bytes are touched, so a mismatched pointer can never delete another record's
// files; the caller's transaction rolls back and the next run retries. A row whose bytes are already gone is still
// marked purged (version +1 once), and a second run finds bytes_purged_at set and purges nothing.
import { documents, documentVersions, employeeDocuments, employees, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, lt, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import type { RetentionHandler } from '../people-retention/retention.ports';
import { EMPLOYEE_DOCUMENT_OWNER_TYPE } from './employee-document.policy';

interface DueRow {
  id: string;
  employeeId: string;
  documentId: string;
}

@Injectable()
export class EmployeeDocumentsRetentionHandler implements RetentionHandler {
  readonly key = 'employee_documents.file';
  readonly dataClass = 'employee_file' as const;

  constructor(private readonly documents: DocumentsService) {}

  async purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number> {
    const s = scoped(scope);
    const due = await tx
      .select({
        id: employeeDocuments.id,
        employeeId: employeeDocuments.employeeId,
        documentId: employeeDocuments.documentId,
      })
      .from(employeeDocuments)
      .innerJoin(
        employees,
        and(
          eq(employees.tenantId, employeeDocuments.tenantId),
          eq(employees.organizationId, employeeDocuments.organizationId),
          eq(employees.id, employeeDocuments.employeeId),
        ),
      )
      .where(
        s.where(
          employeeDocuments,
          and(
            isNull(employeeDocuments.bytesPurgedAt),
            eq(employees.status, 'exited'),
            lt(employees.exitDate, cutOff),
          ),
        ),
      )
      .orderBy(asc(employeeDocuments.id))
      .limit(500);
    if (due.length === 0) return 0;

    const now = new Date();
    let purged = 0;
    for (const candidate of due) {
      const row = await this.lockReciprocal(tx, scope, candidate, cutOff);
      if (row === null) continue;
      // False means an earlier run deleted the bytes and rolled back: the deletion still needs its mark.
      await this.documents.purgeBytes(tx, scope, row.documentId);
      await tx
        .update(employeeDocuments)
        .set({ bytesPurgedAt: now, updatedAt: now, version: sql`${employeeDocuments.version} + 1` })
        .where(
          s.where(
            employeeDocuments,
            and(eq(employeeDocuments.id, row.id), isNull(employeeDocuments.bytesPurgedAt)),
          ),
        );
      purged += 1;
    }
    return purged;
  }

  /**
   * Locks the row and the kernel rows it points at and checks that they still agree. Null when the row was purged
   * or repointed since the batch read (nothing is deleted; the next run reads it again). Throws when the stored
   * pointer does not hold, before `purgeBytes` can touch storage. The lock is held in the caller's transaction, so
   * the identities cannot change between this check and the deletion.
   */
  private async lockReciprocal(
    tx: DbTransaction,
    scope: TxScope,
    candidate: DueRow,
    cutOff: string,
  ): Promise<DueRow | null> {
    const s = scoped(scope);
    const [employee] = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(
        s.where(
          employees,
          and(
            eq(employees.id, candidate.employeeId),
            eq(employees.status, 'exited'),
            lt(employees.exitDate, cutOff),
          ),
        ),
      )
      .for('share')
      .limit(1);
    if (employee === undefined) return null;

    const [owner] = await tx
      .select({
        id: employeeDocuments.id,
        employeeId: employeeDocuments.employeeId,
        documentId: employeeDocuments.documentId,
        bytesPurgedAt: employeeDocuments.bytesPurgedAt,
      })
      .from(employeeDocuments)
      .where(s.where(employeeDocuments, eq(employeeDocuments.id, candidate.id)))
      .for('update')
      .limit(1);
    if (
      owner === undefined ||
      owner.bytesPurgedAt !== null ||
      owner.employeeId !== candidate.employeeId
    )
      return null;
    if (owner.documentId.toLowerCase() !== candidate.documentId.toLowerCase()) return null;

    const [kernelDoc] = await tx
      .select({
        id: documents.id,
        ownerType: documents.ownerType,
        ownerId: documents.ownerId,
        currentVersionId: documents.currentVersionId,
      })
      .from(documents)
      .where(s.where(documents, eq(documents.id, owner.documentId)))
      .for('update')
      .limit(1);
    if (
      kernelDoc === undefined ||
      kernelDoc.id.toLowerCase() !== owner.documentId.toLowerCase() ||
      kernelDoc.ownerType !== EMPLOYEE_DOCUMENT_OWNER_TYPE ||
      kernelDoc.ownerId.toLowerCase() !== owner.id.toLowerCase()
    )
      throw notReciprocal(owner);

    const versions = await tx
      .select({
        id: documentVersions.id,
        tenantId: documentVersions.tenantId,
        organizationId: documentVersions.organizationId,
        documentId: documentVersions.documentId,
      })
      .from(documentVersions)
      .where(s.where(documentVersions, eq(documentVersions.documentId, kernelDoc.id)))
      .orderBy(asc(documentVersions.id))
      .for('update');
    for (const version of versions) {
      if (
        version.documentId.toLowerCase() !== kernelDoc.id.toLowerCase() ||
        version.tenantId.toLowerCase() !== scope.tenantId.toLowerCase() ||
        version.organizationId.toLowerCase() !== scope.organizationId.toLowerCase()
      )
        throw notReciprocal(owner);
    }
    const currentVersionId = kernelDoc.currentVersionId;
    if (
      currentVersionId !== null &&
      !versions.some((version) => version.id.toLowerCase() === currentVersionId.toLowerCase())
    )
      throw notReciprocal(owner);
    return { id: owner.id, employeeId: owner.employeeId, documentId: owner.documentId };
  }
}

const notReciprocal = (row: DueRow): Error =>
  new Error(
    `employee document ${row.id} is not the reciprocal owner of kernel document ${row.documentId}`,
  );
