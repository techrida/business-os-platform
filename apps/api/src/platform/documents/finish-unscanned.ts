// DOCUMENTS_SCAN_MODE=off: the deployment runs without clamd, so a received upload is finished without a virus scan.
// The upload's own checks have already run (declared and counted size, magic-byte type check, sha256), and the
// immutability rules are unchanged. The version becomes `clean` through the one shared path (markVersionClean), but
// it is never labelled as a scan: scan_engine is 'none' and the `document.scanned` audit result says the scan was
// skipped because it is disabled. Used by the upload (DocumentsService), by the scan processor for jobs queued before
// the switch, and by the sweeper for versions left quarantined or scan_failed (scanner unreachable) before it.
import { documents, documentVersions, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';

import type { Db } from '../db/db.module';
import { systemActor, withTx, type TxScope } from '../db/tx';
import type { AuditPort } from './documents.ports';
import { markVersionClean } from './mark-version-clean';
import type { StorageAdapter } from './storage.adapter';

/** `scan_engine` of a version finished with the scan disabled: no scanner looked at it. */
export const UNSCANNED_ENGINE = 'none';
/** The `document.scanned` audit result of such a version. */
export const SCAN_SKIPPED_RESULT = 'skipped_scan_disabled';

type VersionRow = typeof documentVersions.$inferSelect;

/**
 * Moves a quarantined version's bytes to clean storage, then marks it `clean` with engine 'none'. Returns the clean
 * row, or null when nothing was done: its upload never recorded its checks (no sha256 or detected type), its
 * document was removed, or it is no longer quarantined (another run finished it). `promote` is idempotent and runs
 * outside the transaction (no file I/O inside withTx), and the mark only applies to a still-quarantined version, so
 * a retry or a concurrent run never audits twice. Errors propagate: the caller leaves the version quarantined and
 * the sweeper tries again.
 */
export async function finishUnscanned(
  deps: { db: Db; storage: StorageAdapter; audit: AuditPort },
  scope: TxScope,
  v: Pick<VersionRow, 'id' | 'documentId' | 'version' | 'sha256' | 'detectedMime' | 'storageKey'>,
): Promise<VersionRow | null> {
  if (v.sha256 === null || v.detectedMime === null) return null;
  const s = scoped(scope);
  const [doc] = await deps.db
    .select({ removedAt: documents.removedAt })
    .from(documents)
    .where(s.where(documents, eq(documents.id, v.documentId)))
    .limit(1);
  // A removed document's bytes are deleted with it: there is nothing to finish.
  if (doc === undefined || doc.removedAt !== null) return null;
  await deps.storage.promote(v.storageKey);
  return withTx(deps.db, scope, systemActor('docs.scan'), (tx) =>
    markVersionClean(tx, deps.audit, scope, v, {
      result: SCAN_SKIPPED_RESULT,
      engine: UNSCANNED_ENGINE,
    }),
  );
}
