import type { Permission } from '@bos/contracts';
import type { Db } from '@bos/db';

import type { ResourceRef } from '../../../platform/authz/can';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';

export const EMPLOYEE_PAYOUT_OWNER_TYPE = 'employee_payout';

export type EmployeeOpenHandoffLoader = (
  scope: TxScope,
  employeeId: string,
  tx?: DbTransaction,
) => Promise<{ tenantId: string; organizationId: string; openCount: number } | undefined>;

export class EmployeePayoutDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = EMPLOYEE_PAYOUT_OWNER_TYPE;
  readonly uploadPermission: Permission = 'payables.payout.record';
  readonly readPermission: Permission = 'expense.read';

  constructor(_load: EmployeeOpenHandoffLoader) {}

  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    throw new Error('not implemented');
  }

  canAttach(_scope: TxScope, _ownerId: string, _tx?: DbTransaction): Promise<boolean> {
    throw new Error('not implemented');
  }

  allowsSystemActor(): Promise<boolean> {
    throw new Error('not implemented');
  }
}

export function drizzleEmployeeOpenHandoffLoader(_db: Db): EmployeeOpenHandoffLoader {
  return async () => {
    throw new Error('not implemented');
  };
}
