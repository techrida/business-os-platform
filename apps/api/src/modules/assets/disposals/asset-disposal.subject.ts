import { ASSET_DISPOSAL_DOCUMENT_TYPE } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { AssetDisposalsService } from './asset-disposals.service';

export class AssetDisposalSubject implements ApprovalSubject {
  readonly documentType = ASSET_DISPOSAL_DOCUMENT_TYPE;

  constructor(private readonly disposals: AssetDisposalsService) {}

  onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    return this.disposals.decide(tx, documentId, outcome);
  }
}
