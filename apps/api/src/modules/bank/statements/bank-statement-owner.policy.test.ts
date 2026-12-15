import type { Permission, Scope } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../../platform/authz/principal';
import type { TxScope } from '../../../platform/db/tx';
import {
  BankStatementDocumentOwnerPolicy,
  type BankAccountHead,
  type BankAccountHeadLoader,
} from './bank-statement-owner.policy';
import { BANK_STATEMENT_OWNER_TYPE } from './bank-statement.constants';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope: TxScope = { tenantId: id(1), organizationId: id(2) };

let principal: Principal | undefined;
vi.mock('../../../platform/tenancy/request-context', () => ({
  currentPrincipal: () => principal,
}));

function staff(granted: Permission[], over: Partial<Principal> = {}): Principal {
  return {
    userId: id(3),
    zitadelUserId: 'z-me',
    tenantId: id(1),
    organizationId: id(2),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: id(9),
    roles: ['accountant'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((p) => [p, 'all'])),
    ...over,
  };
}

const NORMAL = id(10);
const PAYROLL = id(11);
const RETIRED = id(12);
const heads = new Map<string, BankAccountHead>([
  [
    NORMAL,
    {
      tenantId: id(1),
      organizationId: id(2),
      status: 'active',
      isPayrollAccount: false,
    },
  ],
  [
    PAYROLL,
    {
      tenantId: id(1),
      organizationId: id(2),
      status: 'active',
      isPayrollAccount: true,
    },
  ],
  [
    RETIRED,
    {
      tenantId: id(1),
      organizationId: id(2),
      status: 'retired',
      isPayrollAccount: false,
    },
  ],
]);
const load: BankAccountHeadLoader = (_scope, bankAccountId) =>
  Promise.resolve(heads.get(bankAccountId));

beforeEach(() => {
  principal = undefined;
});

describe('bank statement document owner policy', () => {
  it("U1 the file follows the account's payroll mark", async () => {
    const policy = new BankStatementDocumentOwnerPolicy(load);
    const ref = { tenantId: id(1), organizationId: id(2), sodUserIds: [] };

    principal = staff(['bank.read', 'documents.read']);
    expect(await policy.resource(scope, NORMAL)).toEqual(ref);

    expect(await policy.resource(scope, PAYROLL)).toBeNull();

    principal = staff(['bank.read', 'documents.read', 'payroll.payout.read']);
    expect(await policy.resource(scope, PAYROLL)).toEqual(ref);

    principal = undefined;
    expect(await policy.resource(scope, PAYROLL)).toEqual(ref);

    principal = staff(['bank.read']);
    expect(await policy.canAttach(scope, RETIRED)).toBe(false);
    expect(await policy.canAttach(scope, NORMAL)).toBe(true);
    expect(await policy.allowsSystemActor(scope, NORMAL, { kind: 'system', id: 'system:x' })).toBe(
      false,
    );

    expect(policy.ownerType).toBe(BANK_STATEMENT_OWNER_TYPE);
    expect(policy.allowedMime).toEqual(['text/csv']);
  });
});
