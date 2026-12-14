import { describe, expect, it, vi } from 'vitest';

import type { DeliveryOrderStatus } from '@bos/contracts';
import type { DbTransaction } from '../../../../platform/db/db.module';
import {
  DELIVERY_NOTE_RENDER_JOB_PREFIX,
  DELIVERY_ORDER_OWNER_TYPE,
  DeliveryOrderOwnerPolicy,
  type DeliveryOrderHeadLoader,
} from './delivery-order-owner.policy';

const scope = { tenantId: 'tenant-1', organizationId: 'org-1' };
const head = {
  tenantId: scope.tenantId,
  organizationId: scope.organizationId,
  customerPartyId: 'customer-1',
  status: 'dispatched' as const,
};
const renderJob = { kind: 'system' as const, id: `system:${DELIVERY_NOTE_RENDER_JOB_PREFIX}` };

const policyWith = (status: DeliveryOrderStatus | undefined) => {
  const load = vi
    .fn<DeliveryOrderHeadLoader>()
    .mockResolvedValue(status === undefined ? undefined : { ...head, status });
  return { policy: new DeliveryOrderOwnerPolicy(load), load };
};

describe('DeliveryOrderOwnerPolicy', () => {
  it('allows a person to attach the signed note only while dispatched', async () => {
    await expect(policyWith('dispatched').policy.canAttach(scope, 'do-1')).resolves.toBe(true);
    await expect(policyWith('reserved').policy.canAttach(scope, 'do-1')).resolves.toBe(false);
    await expect(policyWith('delivered').policy.canAttach(scope, 'do-1')).resolves.toBe(false);
  });

  it('allows only the delivery note render job on dispatched or delivered orders', async () => {
    await expect(
      policyWith('dispatched').policy.allowsSystemActor(scope, 'do-1', renderJob),
    ).resolves.toBe(true);
    await expect(
      policyWith('delivered').policy.allowsSystemActor(scope, 'do-1', renderJob),
    ).resolves.toBe(true);
    await expect(
      policyWith('reserved').policy.allowsSystemActor(scope, 'do-1', renderJob),
    ).resolves.toBe(false);

    const { policy, load } = policyWith('dispatched');
    await expect(
      policy.allowsSystemActor(scope, 'do-1', { kind: 'system', id: 'system:other' }),
    ).resolves.toBe(false);
    await expect(
      policy.allowsSystemActor(scope, 'do-1', { kind: 'user', id: renderJob.id }),
    ).resolves.toBe(false);
    expect(load).not.toHaveBeenCalled();
  });

  it('names the customer, permissions and owner type', async () => {
    const { policy } = policyWith('dispatched');
    expect(policy.ownerType).toBe(DELIVERY_ORDER_OWNER_TYPE);
    expect(DELIVERY_ORDER_OWNER_TYPE).toBe('delivery_order');
    expect(policy.uploadPermission).toBe('inventory.delivery.acknowledge');
    expect(policy.readPermission).toBe('inventory.stock.read');
    await expect(policy.resource(scope, 'do-1')).resolves.toMatchObject({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      customerPartyId: head.customerPartyId,
      ownerUserId: null,
      sodUserIds: [],
    });
    await expect(policyWith(undefined).policy.resource(scope, 'do-1')).resolves.toBeNull();
  });

  it('passes a transaction and the attach lock request to the loader', async () => {
    const { policy, load } = policyWith('dispatched');
    const tx = { marker: 'tx' } as unknown as DbTransaction;
    await expect(policy.canAttach(scope, 'do-1', tx)).resolves.toBe(true);
    expect(load).toHaveBeenCalledWith(scope, 'do-1', tx, true);
  });
});
