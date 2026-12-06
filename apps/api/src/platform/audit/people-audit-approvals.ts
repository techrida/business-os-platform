// Looks up the document type of the approval requests that the approval-linked rows of one audit page name (P7, H01;
// RESOLUTIONS-R3 R-13). One query, in the caller's transaction, filtered on the caller's tenant (R-07).
import type { AuditEventDto } from '@bos/contracts';

import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import type { ApprovalDocumentTypes } from './people-redaction';

export function loadApprovalDocumentTypes(
  _tx: DbTransaction,
  _scope: TxScope,
  _items: readonly AuditEventDto[],
): Promise<ApprovalDocumentTypes> {
  return Promise.reject(new Error('not implemented'));
}
