// Approval subject of a payroll run (P7 unit F30): on the final decision the run is locked or superseded in the
// approval engine's own transaction. No link (notify templates allow only inbox, memos, quotations, projects).
import { PAYROLL_RUN_DOCUMENT_TYPE } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { PayrollRunsService } from './payroll-runs.service';

@Injectable()
export class PayrollRunSubject implements ApprovalSubject {
  readonly documentType = PAYROLL_RUN_DOCUMENT_TYPE;
  constructor(private readonly runs: PayrollRunsService) {}

  onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    return this.runs.decide(tx, documentId, outcome);
  }
}
