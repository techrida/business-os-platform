import { describe, it, expect, vi } from 'vitest';
import type { DbTransaction } from '../../platform/db/db.module';
import type { Session } from './uat-store';
import { UatPackageDocumentOwnerPolicy } from './uat-package-document.policy';
import * as context from '../../platform/tenancy/request-context';
const scope = { tenantId: 'tenant', organizationId: 'entity' };
const customer = {
  ...scope,
  userId: 'customer-user',
  partyId: 'customer',
  kind: 'customer' as const,
};
const tx = {} as DbTransaction;
function policy(sessionStatus: Session['status'], status = 'uat') {
  return new UatPackageDocumentOwnerPolicy(
    () =>
      Promise.resolve({
        ...scope,
        projectId: 'project',
        projectManagerUserId: 'pm',
        customerPartyId: 'customer',
        assigneeUserIds: [],
        status,
        sessionStatus,
      }),
    (_scope, _project, user) => Promise.resolve(user === 'member'),
  );
}
describe('UAT package policy', () => {
  it('reads as the team member and uploads against the project manager', async () => {
    const p = policy('draft');
    const spy = vi
      .spyOn(context, 'currentPrincipal')
      .mockReturnValue({ userId: 'member' } as ReturnType<typeof context.currentPrincipal>);
    try {
      expect(p.readPermission).toBe('uat.read');
      expect(await p.resource(scope, 'session')).toMatchObject({ ...scope, ownerUserId: 'member' });
      expect(await p.uploadGrants(scope, 'session')).toMatchObject([
        { action: 'uat.write', ref: { ...scope, ownerUserId: 'pm' } },
      ]);
    } finally {
      spy.mockRestore();
    }
  });
  it.each([
    'draft',
    'sent_to_customer',
    'accepted',
    'accepted_with_observations',
    'rejected',
  ] as const)('controls customer access and attachment at %s', async (status) => {
    const p = policy(status);
    expect(await p.canAttach(scope, 'session', tx)).toBe(
      status === 'draft' || status === 'sent_to_customer',
    );
    expect(await p.allowsCounterparty(customer, 'session', tx)).toBe(status === 'sent_to_customer');
    expect(await p.allowsCounterparty({ ...customer, partyId: 'another' }, 'session', tx)).toBe(
      false,
    );
    expect(await p.allowsCounterparty({ ...customer, kind: 'vendor' }, 'session', tx)).toBe(false);
  });
  it('refuses attachments on closed projects', async () => {
    expect(await policy('draft', 'completed').canAttach(scope, 'session', tx)).toBe(false);
  });
});
