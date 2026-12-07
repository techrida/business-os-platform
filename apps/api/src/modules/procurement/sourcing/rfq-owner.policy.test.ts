// The rfq document owner policy (unit S03) on a stub loader: no database.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/sourcing/rfq-owner.policy.test.ts
import { describe, expect, it, vi } from 'vitest';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { RfqOwnerPolicy, type RfqHeadLoader, type RfqOwnerHead } from './rfq-owner.policy';

const scope: TxScope = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
};
const rfqId = '00000000-0000-4000-8000-000000000003';

const head = (status: RfqOwnerHead['status']): RfqOwnerHead => ({ ...scope, status });

describe('RfqOwnerPolicy', () => {
  it('allows files only while the RFQ is open', async () => {
    const tx = {} as DbTransaction;
    for (const [status, expected] of [
      ['open', true],
      ['closed', false],
      ['recommended', false],
      ['cancelled', false],
    ] as const) {
      const load = vi.fn<RfqHeadLoader>().mockResolvedValue(head(status));
      const policy = new RfqOwnerPolicy(load);
      expect(await policy.canAttach(scope, rfqId, tx)).toBe(expected);
      expect(load).toHaveBeenCalledWith(scope, rfqId, { tx, lock: 'share' });
    }

    const missing = new RfqOwnerPolicy(vi.fn<RfqHeadLoader>().mockResolvedValue(undefined));
    expect(await missing.canAttach(scope, rfqId)).toBe(false);
  });

  it("names the RFQ's entity as the resource and refuses the system actor", async () => {
    const load = vi
      .fn<RfqHeadLoader>()
      .mockResolvedValueOnce(head('open'))
      .mockResolvedValueOnce(undefined);
    const policy = new RfqOwnerPolicy(load);

    expect(await policy.resource(scope, rfqId)).toEqual(scope);
    expect(await policy.resource(scope, rfqId)).toBeNull();
    expect(load).toHaveBeenNthCalledWith(1, scope, rfqId, undefined);
    expect(await policy.allowsSystemActor()).toBe(false);
  });
});
