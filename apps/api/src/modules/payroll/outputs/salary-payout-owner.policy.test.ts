import { describe, expect, it } from 'vitest';

import { inPrincipal, principalWith } from '../../../testing/test/principal';
import {
  SalaryPayoutDocumentOwnerPolicy,
  type SalaryPayoutHead,
} from './salary-payout-owner.policy';

const scope = { tenantId: 't1', organizationId: 'o1' };

const headOf = (over: Partial<SalaryPayoutHead> = {}): SalaryPayoutHead => ({
  tenantId: 't1',
  organizationId: 'o1',
  status: 'locked',
  recordedCount: 2,
  ...over,
});

describe('SalaryPayoutDocumentOwnerPolicy', () => {
  it('O1 salary proofs only for payroll holders', async () => {
    const policy = new SalaryPayoutDocumentOwnerPolicy(() => Promise.resolve(headOf()));
    expect(policy.ownerType).toBe('salary_payout');
    expect(policy.readPermission).toBe('payroll.payout.read');

    const withoutPayroll = principalWith([
      ['documents.read', 'all'],
      ['payables.payout.record', 'all'],
    ]);
    expect(await inPrincipal(withoutPayroll, () => policy.resource(scope, 'r1'))).toBeNull();

    const payroll = principalWith([
      ['documents.read', 'all'],
      ['payroll.payout.read', 'all'],
    ]);
    expect(await inPrincipal(payroll, () => policy.resource(scope, 'r1'))).toEqual({
      tenantId: 't1',
      organizationId: 'o1',
      sodUserIds: [],
    });
    expect(await policy.resource(scope, 'r1')).toEqual({
      tenantId: 't1',
      organizationId: 'o1',
      sodUserIds: [],
    });

    const superseded = new SalaryPayoutDocumentOwnerPolicy(() =>
      Promise.resolve(headOf({ status: 'superseded' })),
    );
    expect(await superseded.canAttach(scope, 'r1')).toBe(false);
    const noRecorded = new SalaryPayoutDocumentOwnerPolicy(() =>
      Promise.resolve(headOf({ recordedCount: 0 })),
    );
    expect(await noRecorded.canAttach(scope, 'r1')).toBe(false);
    expect(await policy.canAttach(scope, 'r1')).toBe(true);
  });
});
