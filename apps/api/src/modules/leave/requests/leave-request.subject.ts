import { Injectable } from '@nestjs/common';
import { LEAVE_REQUEST_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import type { ApprovalSubject } from '../../approvals/requests.service';
import type { DbTransaction } from '../../../platform/db/tx';
import { LeaveBalancesService } from '../leave-balances.service';
import { LeaveYearsService } from '../leave-years.service';
import { DocumentsService } from '../../../platform/documents/documents.service';

@Injectable()
export class LeaveRequestSubject implements ApprovalSubject {
  readonly documentType = LEAVE_REQUEST_DOCUMENT_TYPE;
  constructor(
    private readonly balances: LeaveBalancesService,
    private readonly years: LeaveYearsService,
    private readonly documents: DocumentsService,
  ) {}
  async onStepDecided(
    _tx: DbTransaction,
    _documentId: string,
    _step: { seq: number; stepKey: string; deciderUserId: string; decidedAt: Date },
  ): Promise<void> {
    throw new Error('not implemented');
  }
  async onDecided(
    _tx: DbTransaction,
    _documentId: string,
    _outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
