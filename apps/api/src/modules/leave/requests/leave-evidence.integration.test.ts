import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { leaveRequests, scoped } from '@bos/db';
import { READ_ONLY, systemActor, withTx } from '../../../platform/db/tx';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { LeaveRequestOwnerPolicy } from './leave-request-document.policy';
import { LeaveEvidenceRetentionHandler } from './leave-requests.retention';
import { createLeaveHarness, seedRequestStatus } from './test/harness';

describe('leave evidence retention and upload policy (W11–W12)', () => {
  let h: Awaited<ReturnType<typeof createLeaveHarness>>;
  beforeAll(async () => {
    h = await createLeaveHarness();
  });
  afterAll(async () => h?.done());

  it('W11 purges an expired reason once and leaves later evidence alone', async () => {
    const request = await seedRequestStatus(
      h,
      'approved',
      {
        leaveTypeId: h.sensitiveTypeId,
        startDate: '2026-01-05',
        endDate: '2026-01-07',
        reason: 'flu',
      },
      { policyId: h.sensitivePolicyId },
    );
    const handler = new LeaveEvidenceRetentionHandler(h.db, h.documents as never);
    const first = await withTx(h.db, h.scope, systemActor('h12-retention'), (tx) =>
      handler.purge(tx, h.scope, '2026-06-01'),
    );
    const second = await withTx(h.db, h.scope, systemActor('h12-retention'), (tx) =>
      handler.purge(tx, h.scope, '2026-06-01'),
    );
    expect(first).toBe(1);
    expect(second).toBe(0);
    h.principal.grants.set('leave.sensitive.read', 'all');
    const purged = await h.service.get(request.id);
    expect(purged.reason).toBeNull();
    const [row] = await withTx(
      h.db,
      h.scope,
      systemActor('h12-retention'),
      (tx) =>
        tx
          .select({ reasonPurgedAt: leaveRequests.reasonPurgedAt })
          .from(leaveRequests)
          .where(scoped(h.scope).where(leaveRequests, eq(leaveRequests.id, request.id)))
          .limit(1),
      READ_ONLY,
    );
    expect(row?.reasonPurgedAt).toBeInstanceOf(Date);
  });

  it('W12 permits only editable uploads after retention is configured', async () => {
    const draft = await h.service.create({
      leaveTypeId: h.typeId,
      startDate: '2026-12-14',
      endDate: '2026-12-15',
      startPart: 'full',
      endPart: 'full',
    });
    const policy = new LeaveRequestOwnerPolicy(h.db, h.service, h.retention as never);
    await expect(
      withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
        policy.canAttach(h.scope, draft.id, tx),
      ),
    ).rejects.toMatchObject({ response: { code: 'retention_not_set' } });
    h.retention.isSet = () => Promise.resolve(true);
    expect(
      await withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
        policy.canAttach(h.scope, draft.id, tx),
      ),
    ).toBe(true);
    const resource = await runWithRequestStore('h12-resource', async () => {
      bindIdentity({
        tenantId: h.scope.tenantId,
        organizationId: h.scope.organizationId,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: 'unused',
        userId: h.userId,
        roles: [],
        departmentId: null,
        tokenExp: 2_000_000_000,
      });
      bindPrincipal(h.principal);
      return policy.resource(h.scope, draft.id);
    });
    expect(resource).toMatchObject({ ownerUserId: h.userId });

    const submitted = await seedRequestStatus(h, 'submitted');
    expect(
      await withTx(h.db, h.scope, systemActor('h12-test'), (tx) =>
        policy.canAttach(h.scope, submitted.id, tx),
      ),
    ).toBe(false);
  });
});
