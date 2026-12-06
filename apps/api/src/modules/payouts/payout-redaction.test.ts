// Who may see a payout (P7 unit F11, AC-12): one redaction function keyed by the kind of payee.
import type { Permission, Scope } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../platform/authz/can';
import { redactPayout } from './payout-redaction';

function principalWith(permissions: readonly Permission[]): Principal {
  return {
    userId: '00000000-0000-4000-8000-000000000003',
    zitadelUserId: 'z-user',
    tenantId: '00000000-0000-4000-8000-000000000001',
    organizationId: '00000000-0000-4000-8000-000000000002',
    orgKind: 'staff',
    partyId: null,
    idpOrgId: '00000000-0000-4000-8000-000000000009',
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(permissions.map((p) => [p, 'all'])),
  };
}

const vendorPayout = { id: 'p1', payeeKind: 'vendor' as const, amount: '400.00' };

describe('redactPayout', () => {
  it('X1 a vendor payout is shown to record or confirm holders and hidden from others', () => {
    expect(redactPayout(principalWith(['payables.payout.record']), vendorPayout, [])).toBe(
      vendorPayout,
    );
    expect(redactPayout(principalWith(['payables.payout.confirm']), vendorPayout, [])).toBe(
      vendorPayout,
    );
    expect(redactPayout(principalWith([]), vendorPayout, [])).toBeNull();
    expect(redactPayout(principalWith(['payment.read']), vendorPayout, [])).toBeNull();
  });

  it('X2 an unknown payee kind is hidden; a server read sees a vendor payout', () => {
    const employee = { ...vendorPayout, payeeKind: 'employee' as never };
    expect(
      redactPayout(
        principalWith(['payables.payout.record', 'payables.payout.confirm']),
        employee,
        [],
      ),
    ).toBeNull();
    expect(redactPayout(undefined, employee, [])).toBeNull();
    expect(redactPayout(undefined, vendorPayout, ['payment_request_line'])).toBe(vendorPayout);
  });
});
