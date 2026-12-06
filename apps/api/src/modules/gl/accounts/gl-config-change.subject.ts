// The approval subject of gl_config_change (P7 unit F04): an approved chart, role or link change applies; a returned
// or rejected one is closed without applying. No `link`: the decided email allows only a few areas
// (platform/notify/templates.ts), so the bell notice of GlConfigChangesService carries the page link instead.
import { GL_CONFIG_CHANGE_DOCUMENT_TYPE } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';
import type { GlConfigChangesService } from './gl-config-changes.service';

export class GlConfigChangeSubject implements ApprovalSubject {
  readonly documentType = GL_CONFIG_CHANGE_DOCUMENT_TYPE;

  constructor(private readonly changes: GlConfigChangesService) {}

  onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    return outcome === 'approved'
      ? this.changes.applyApproved(tx, documentId)
      : this.changes.markRejected(tx, documentId);
  }

  // Withdraw already moved the change before it cancelled the request.
  onCancelled(_tx: DbTransaction, _documentId: string, _reason: string): Promise<void> {
    return Promise.resolve();
  }
}
