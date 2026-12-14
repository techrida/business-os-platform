import type { ApprovalContext } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { AdvancesService } from './travel-advances.service';
import { TRAVEL_ADVANCE_OWNER_TYPE } from './travel-advance-document.policy';

@Injectable()
export class TravelAdvanceSubject implements ApprovalSubject {
  readonly documentType = TRAVEL_ADVANCE_OWNER_TYPE;

  constructor(private readonly advances: AdvancesService) {}

  async onDecided(
    _tx: DbTransaction,
    _documentId: string,
    _outcome: 'approved' | 'returned' | 'rejected',
    _decision: { requestId: string; snapshot: unknown },
  ): Promise<void> {
    throw new Error('not implemented');
  }

  link(_tx: DbTransaction, documentId: string): Promise<string | undefined> {
    return Promise.resolve(`/expenses/advances/${documentId}`);
  }

  context(
    _q: Db,
    _scope: TxScope,
    _request: { documentId: string; snapshot: unknown },
    _viewer: Principal,
  ): Promise<ApprovalContext | null> {
    throw new Error('not implemented');
  }
}
