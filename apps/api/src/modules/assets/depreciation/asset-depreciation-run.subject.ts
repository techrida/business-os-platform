import { ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { AssetDepreciationService } from './asset-depreciation.service';

export class AssetDepreciationRunSubject implements ApprovalSubject {
  readonly documentType = ASSET_DEPRECIATION_RUN_DOCUMENT_TYPE;

  constructor(private readonly runs: AssetDepreciationService) {}

  onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    return this.runs.decide(tx, documentId, outcome);
  }
}
