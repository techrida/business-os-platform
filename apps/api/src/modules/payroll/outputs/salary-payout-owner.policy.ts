import type { Permission } from '@bos/contracts';

import type { ResourceRef } from '../../../platform/authz/can';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { SALARY_PROOF_OWNER_TYPE } from './salary-payout.rules';

export interface SalaryPayoutHead {
  tenantId: string;
  organizationId: string;
  status: string;
  recordedCount: number;
}

export type SalaryPayoutHeadLoader = (
  scope: TxScope,
  runId: string,
  tx?: DbTransaction,
) => Promise<SalaryPayoutHead | undefined>;

export class SalaryPayoutDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = SALARY_PROOF_OWNER_TYPE;
  readonly uploadPermission: Permission = 'payables.payout.record';
  readonly readPermission: Permission = 'payroll.payout.read';

  constructor(private readonly load: SalaryPayoutHeadLoader) {}

  resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    void scope;
    void ownerId;
    void this.load;
    return Promise.reject(new Error('not implemented'));
  }

  canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    void scope;
    void ownerId;
    void tx;
    void this.load;
    return Promise.reject(new Error('not implemented'));
  }

  allowsSystemActor(): Promise<boolean> {
    void this.load;
    return Promise.reject(new Error('not implemented'));
  }
}

export function drizzleSalaryPayoutHeadLoader(db: Db): SalaryPayoutHeadLoader {
  void db;
  return () => Promise.reject(new Error('not implemented'));
}
