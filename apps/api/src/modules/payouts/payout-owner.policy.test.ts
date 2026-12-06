// The document owner policy of payout proofs (P7 unit F11): owner id is the payment request id.
import { PAYMENT_REQUEST_STATUSES } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { DbTransaction } from '../../platform/db/db.module';
import { PAYOUT_OWNER_TYPE, PayoutDocumentOwnerPolicy } from './payout-owner.policy';

const scope = { tenantId: 't1', organizationId: 'o1' };
const tx = {} as DbTransaction;
const notFrozen = () => Promise.resolve(false);

describe('PayoutDocumentOwnerPolicy', () => {
  it('O1 resource is null for an unknown request', async () => {
    const policy = new PayoutDocumentOwnerPolicy(
      (_s, id) =>
        Promise.resolve(
          id === 'r1' ? { status: 'approved', tenantId: 't1', organizationId: 'o1' } : undefined,
        ),
      notFrozen,
    );
    expect(policy.ownerType).toBe(PAYOUT_OWNER_TYPE);
    expect(await policy.resource(scope, 'nope')).toBeNull();
    expect(await policy.resource(scope, 'r1')).toEqual({
      tenantId: 't1',
      organizationId: 'o1',
      sodUserIds: [],
    });
  });

  it.each(PAYMENT_REQUEST_STATUSES.map((s) => [s, s === 'approved' || s === 'partially_paid']))(
    'O2 canAttach only while the request is approved or partially paid (%s: %s)',
    async (status, allowed) => {
      const policy = new PayoutDocumentOwnerPolicy(
        () => Promise.resolve({ status, tenantId: 't1', organizationId: 'o1' }),
        notFrozen,
      );
      expect(await policy.canAttach(scope, 'r1', tx)).toBe(allowed);
      const missing = new PayoutDocumentOwnerPolicy(() => Promise.resolve(undefined), notFrozen);
      expect(await missing.canAttach(scope, 'r1', tx)).toBe(false);
    },
  );

  it('O3 upload needs payables.payout.record; the system actor is refused', async () => {
    const policy = new PayoutDocumentOwnerPolicy(() => Promise.resolve(undefined), notFrozen);
    expect(policy.uploadPermission).toBe('payables.payout.record');
    expect(policy.readPermission).toBe('payables.payout.record');
    expect(await policy.allowsSystemActor()).toBe(false);
  });

  it('O5 a proof of a confirmed or reversed payout cannot be removed or replaced; new proof still can be added', async () => {
    const asked: string[] = [];
    const policy = new PayoutDocumentOwnerPolicy(
      () => Promise.resolve({ status: 'partially_paid', tenantId: 't1', organizationId: 'o1' }),
      (_s, documentId) => {
        asked.push(documentId);
        return Promise.resolve(documentId === 'kept');
      },
    );
    expect(await policy.canAttach(scope, 'r1', tx)).toBe(true);
    expect(await policy.canAttach(scope, 'r1', tx, 'kept')).toBe(false);
    expect(await policy.canAttach(scope, 'r1', tx, 'loose')).toBe(true);
    expect(asked).toEqual(['kept', 'loose']);
  });
});
