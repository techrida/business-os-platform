// Test support for the stream D suites (not shipped: the Dockerfile must delete pm-documents.seed.js). Writes
// `documents` + `document_versions` rows the way a finished scan leaves them, without storage or a scanner: the
// rules under test read only the rows. `current_version_id` points at a version only when it is clean, as the scan
// processor sets it; a newer version that is quarantined or infected leaves the older clean one current, which is
// exactly the case issueLinkForOwner must refuse (it serves the newest version only).
import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { Db } from '../../../../platform/db/db.module';
import { type DbTransaction, systemActor, type TxScope, withTx } from '../../../../platform/db/tx';

export type SeedScanStatus = 'clean' | 'infected' | 'quarantined';

export interface SeededPmDocument {
  documentId: string;
  versionId: string;
}

const SEED_ACTOR = () => systemActor('pm-documents-seed');

/** A document of `owner` with version 1 in `status`. */
export async function seedPmDocument(
  db: Db,
  scope: TxScope,
  owner: { ownerType: string; ownerId: string },
  status: SeedScanStatus = 'clean',
): Promise<SeededPmDocument> {
  return withTx(db, scope, SEED_ACTOR(), async (tx) => {
    const inserted = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
          VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${owner.ownerType},
            ${owner.ownerId}::uuid)
          RETURNING id`,
    );
    const documentId = inserted.rows[0]?.id;
    if (documentId === undefined) throw new Error('pm documents seed: no document id');
    const versionId = await insertVersion(tx, scope, documentId, 1, status);
    return { documentId, versionId };
  });
}

/** A newer version of `documentId` in `status`; the document's current version moves only when it is clean. */
export async function addPmDocumentVersion(
  db: Db,
  scope: TxScope,
  documentId: string,
  status: SeedScanStatus,
): Promise<string> {
  return withTx(db, scope, SEED_ACTOR(), async (tx) => {
    const newest = await tx.execute<{ next: number }>(
      sql`SELECT COALESCE(MAX(version), 0) + 1 AS next FROM app.document_versions
          WHERE tenant_id = ${scope.tenantId}::uuid AND document_id = ${documentId}::uuid`,
    );
    return insertVersion(tx, scope, documentId, Number(newest.rows[0]?.next ?? 1), status);
  });
}

/** Soft-removes the document, as DocumentsService.remove does. */
export async function removePmDocument(db: Db, scope: TxScope, documentId: string): Promise<void> {
  await withTx(db, scope, SEED_ACTOR(), (tx) =>
    tx.execute(
      sql`UPDATE app.documents SET removed_at = now()
          WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${documentId}::uuid`,
    ),
  );
}

async function insertVersion(
  tx: DbTransaction,
  scope: TxScope,
  documentId: string,
  version: number,
  status: SeedScanStatus,
): Promise<string> {
  const scanned = status === 'quarantined' ? sql`NULL` : sql`now()`;
  const inserted = await tx.execute<{ id: string }>(
    sql`INSERT INTO app.document_versions
          (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes, storage_key,
           status, scanned_at)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${documentId}::uuid, ${version},
          ${`signed-${version}.pdf`}, 'application/pdf', 1024, ${`${scope.tenantId}/${randomUUID()}`},
          ${status}, ${scanned})
        RETURNING id`,
  );
  const versionId = inserted.rows[0]?.id;
  if (versionId === undefined) throw new Error('pm documents seed: no version id');
  if (status === 'clean') {
    await tx.execute(
      sql`UPDATE app.documents SET current_version_id = ${versionId}::uuid
          WHERE tenant_id = ${scope.tenantId}::uuid AND id = ${documentId}::uuid`,
    );
  }
  return versionId;
}
