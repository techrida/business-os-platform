import type { Permission, RoleKey, Scope } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../platform/authz/principal';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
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

function principalWith(
  grants: readonly [Permission, Scope][],
  roles: readonly RoleKey[] = ['accountant'],
): Principal {
  return {
    userId: 'u1',
    zitadelUserId: 'z1',
    tenantId: 't1',
    organizationId: 'o1',
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'idp1',
    roles: [...roles],
    departmentId: null,
    status: 'active',
    grants: new Map(grants),
  };
}

function inPrincipal<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('test-salary-policy', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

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
