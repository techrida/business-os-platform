import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { ApprovalsService } from '../../approvals/requests.service';
import type { ContractApprovalFacts, ContractApprovalPort } from '../contract-approval.port';

/** What an approver decides on: the contract as submitted, without clause bodies (they stay on the version row). */
export interface ContractApprovalSnapshot {
  contractNumber: string;
  title: string;
  versionNo: number;
  contractType: ContractApprovalFacts['contractType'];
  customerName: string | null;
  currency: string | null;
  amount: string | null;
  amountNpr: string | null;
  clausesEdited: boolean;
  hasApprovedQuotation: boolean;
  clauses: { key: string; title: string }[];
  contentSha256: string | null; // hex
}

@Injectable()
export class ContractApprovalService implements ContractApprovalPort {
  constructor(private readonly approvals: ApprovalsService) {}

  open(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: {
      contractId: string;
      versionId: string;
      facts: ContractApprovalFacts;
      sodUserIds: string[];
    },
  ): Promise<{ approvalRequestId: string }> {
    void this.approvals;
    throw new Error('not implemented');
  }
}
