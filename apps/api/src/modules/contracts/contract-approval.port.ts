import type { ContractType } from '@bos/contracts';

import type { DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';

/** Nest token of the approval opener. C15 binds ContractApprovalService to it; until then nothing is bound. */
export const CONTRACT_APPROVAL = Symbol('CONTRACT_APPROVAL');

export interface ContractApprovalFacts {
  amountNpr: string | null;
  clausesEdited: boolean;
  contractType: ContractType;
  hasApprovedQuotation: boolean;
}

export interface ContractApprovalPort {
  open(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: {
      contractId: string;
      versionId: string;
      facts: ContractApprovalFacts;
      sodUserIds: string[];
    },
  ): Promise<{ approvalRequestId: string }>;
}
