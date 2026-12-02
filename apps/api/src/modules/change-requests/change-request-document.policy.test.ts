import { describe, expect, it, vi } from 'vitest';
import type { ChangeRequestStatus } from '@bos/contracts';
import type { DbTransaction } from '../../platform/db/db.module';
import { ChangeRequestDocumentOwnerPolicy } from './change-request-document.policy';

const scope = { tenantId: 'tenant', organizationId: 'entity' };
const tx = {} as DbTransaction;
const customer = { ...scope, kind: 'customer' as const, userId: 'user', partyId: 'customer' };
function fixture(crStatus: ChangeRequestStatus, status = 'active') {
  const load = vi.fn(() =>
    Promise.resolve({
      ...scope,
      projectId: 'project',
      projectManagerUserId: 'pm',
      customerPartyId: 'customer',
      status,
      assigneeUserIds: [],
      crStatus,
      signedAddendumDocumentId: 'signed',
      documentIds: ['linked'],
    }),
  );
  return { load, policy: new ChangeRequestDocumentOwnerPolicy(load, () => Promise.resolve(false)) };
}

describe('change request files', () => {
  it('uses the project owner for staff read and each permitted upload action', async () => {
    const { policy } = fixture('submitted');
    const ref = { ...scope, ownerUserId: 'pm', customerPartyId: 'customer', sodUserIds: [] };
    expect(policy.readPermission).toBe('change_request.read');
    expect(await policy.resource(scope, 'cr')).toEqual(ref);
    expect(await policy.uploadGrants(scope, 'cr')).toEqual(
      ['change_request.create', 'change_request.assess', 'change_request.submit'].map((action) => ({
        action,
        ref,
      })),
    );
  });
  it.each(['submitted', 'assessing', 'pending_customer_approval'] as const)(
    'accepts new files from the owning customer in %s',
    async (status) => {
      const { policy, load } = fixture(status);
      expect(await policy.allowsCounterparty(customer, 'cr', tx)).toBe(true);
      expect(load).toHaveBeenCalledWith(customer, 'cr', tx);
      expect(await policy.allowsCounterparty({ ...customer, partyId: 'other' }, 'cr', tx)).toBe(
        false,
      );
      expect(await policy.allowsCounterparty({ ...customer, kind: 'vendor' }, 'cr', tx)).toBe(
        false,
      );
      expect(await policy.canAttach(scope, 'cr', tx, 'new')).toBe(true);
    },
  );
  it.each(['pending_internal_approval', 'approved', 'applied', 'rejected', 'withdrawn'] as const)(
    'freezes all files in %s',
    async (status) => {
      const { policy } = fixture(status);
      expect(await policy.allowsCounterparty(customer, 'cr', tx)).toBe(false);
      expect(await policy.canAttach(scope, 'cr', tx, 'new')).toBe(false);
    },
  );
  it('protects linked evidence while awaiting customer approval', async () => {
    const { policy } = fixture('pending_customer_approval');
    for (const id of ['SIGNED', 'LINKED'])
      expect(await policy.canAttach(scope, 'cr', tx, id)).toBe(false);
  });
  it.each(['completed', 'cancelled'])('refuses files on a %s project', async (status) => {
    expect(await fixture('assessing', status).policy.canAttach(scope, 'cr')).toBe(false);
  });
});
