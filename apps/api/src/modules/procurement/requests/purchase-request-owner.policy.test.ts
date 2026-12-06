// The purchase_request document owner policy (unit S01) on a stub loader: no database.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/requests/purchase-request-owner.policy.test.ts
import { describe, expect, it, vi } from 'vitest';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import {
  PurchaseRequestOwnerPolicy,
  type PurchaseRequestHeadLoader,
  type PurchaseRequestOwnerHead,
} from './purchase-request-owner.policy';
import { purchaseRequestRef } from './purchase-requests.service';

const scope: TxScope = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
};
const prId = '00000000-0000-4000-8000-000000000003';

const head = (status: PurchaseRequestOwnerHead['status']): PurchaseRequestOwnerHead => ({
  ...scope,
  requesterUserId: '00000000-0000-4000-8000-000000000004',
  departmentId: '00000000-0000-4000-8000-000000000005',
  status,
});

describe('PurchaseRequestOwnerPolicy', () => {
  it('resource is the request ref, null when unknown', async () => {
    const found = head('draft');
    const load = vi
      .fn<PurchaseRequestHeadLoader>()
      .mockResolvedValueOnce(found)
      .mockResolvedValueOnce(undefined);
    const policy = new PurchaseRequestOwnerPolicy(load);

    expect(await policy.resource(scope, prId)).toEqual(purchaseRequestRef(found));
    expect(await policy.resource(scope, prId)).toBeNull();
    expect(load).toHaveBeenNthCalledWith(1, scope, prId, undefined);
  });

  it('takes files only while draft or returned, locking the row for share', async () => {
    const tx = {} as DbTransaction;
    for (const [status, expected] of [
      ['draft', true],
      ['returned', true],
      ['submitted', false],
    ] as const) {
      const load = vi.fn<PurchaseRequestHeadLoader>().mockResolvedValue(head(status));
      const policy = new PurchaseRequestOwnerPolicy(load);
      expect(await policy.canAttach(scope, prId, tx)).toBe(expected);
      expect(load).toHaveBeenCalledWith(scope, prId, { tx, lock: 'share' });
    }

    const missing = new PurchaseRequestOwnerPolicy(
      vi.fn<PurchaseRequestHeadLoader>().mockResolvedValue(undefined),
    );
    expect(await missing.canAttach(scope, prId)).toBe(false);
  });

  it('refuses every system actor', async () => {
    const load = vi.fn<PurchaseRequestHeadLoader>().mockResolvedValue(head('draft'));
    const policy = new PurchaseRequestOwnerPolicy(load);
    await expect(policy.allowsSystemActor()).resolves.toBe(false);
    expect(load).not.toHaveBeenCalled();
  });
});
