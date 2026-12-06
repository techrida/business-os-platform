// Looks up the document type of the approval requests that the approval-linked rows of one audit page name (P7, H01;
// RESOLUTIONS-R3 R-13). One query, in the caller's transaction, filtered on the caller's tenant (R-07).
import type { AuditEventDto } from '@bos/contracts';
import { approvalRequests } from '@bos/db';
import { and, eq, inArray } from 'drizzle-orm';

import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import {
  type ApprovalDocumentTypes,
  approvalRequestIdsOf,
  NO_APPROVAL_DOCUMENT_TYPES,
} from './people-redaction';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadApprovalDocumentTypes(
  tx: DbTransaction,
  scope: TxScope,
  items: readonly AuditEventDto[],
): Promise<ApprovalDocumentTypes> {
  // A non-uuid id would make Postgres answer 22P02; such a row stays unclassified and is withheld.
  const ids = approvalRequestIdsOf(items).filter((id) => UUID.test(id));
  if (ids.length === 0) return NO_APPROVAL_DOCUMENT_TYPES;
  // The tenant only, not the organization: the audit list can be tenant-wide.
  const rows = await tx
    .select({ id: approvalRequests.id, documentType: approvalRequests.documentType })
    .from(approvalRequests)
    .where(and(eq(approvalRequests.tenantId, scope.tenantId), inArray(approvalRequests.id, ids)));
  return new Map(rows.map((r) => [r.id, r.documentType]));
}
