import { describe, expect, it } from 'vitest';

import type { DbTransaction } from '../../../platform/db/db.module';
import {
  EMPLOYEE_PAYOUT_OWNER_TYPE,
  EmployeePayoutDocumentOwnerPolicy,
} from './employee-payout-owner.policy';

const scope = { tenantId: 't1', organizationId: 'o1' };
const tx = {} as DbTransaction;

describe('EmployeePayoutDocumentOwnerPolicy', () => {
  it('U1 takes proofs only while the employee has an open item', async () => {
    const policy = new EmployeePayoutDocumentOwnerPolicy((_scope, employeeId) =>
      Promise.resolve(
        employeeId === 'missing'
          ? undefined
          : {
              tenantId: 't1',
              organizationId: 'o1',
              openCount: employeeId === 'e1' ? 1 : 0,
            },
      ),
    );

    expect(policy.ownerType).toBe(EMPLOYEE_PAYOUT_OWNER_TYPE);
    expect(policy.uploadPermission).toBe('payables.payout.record');
    expect(policy.readPermission).toBe('expense.read');
    expect(await policy.canAttach(scope, 'e1', tx)).toBe(true);
    expect(await policy.canAttach(scope, 'e2', tx)).toBe(false);
    expect(await policy.canAttach(scope, 'missing', tx)).toBe(false);
    expect(await policy.allowsSystemActor()).toBe(false);
  });
});
