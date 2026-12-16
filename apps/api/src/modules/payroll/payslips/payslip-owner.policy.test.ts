// Owner policy of a payslip PDF (P7 unit F31, U1). No database: a loader stub answers the payslip head.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/payslips/payslip-owner.policy.test.ts
import { describe, expect, it, vi } from 'vitest';

import type { TxScope } from '../../../platform/db/tx';
import {
  PayslipDocumentOwnerPolicy,
  type PayslipHeadLoader,
  type PayslipOwnerHead,
} from './payslip-owner.policy';

const SCOPE: TxScope = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
};
const PAYSLIP = '33333333-3333-4333-8333-333333333333';
const RENDERER = { kind: 'system' as const, id: 'system:payslip-render' };

function policy(load: PayslipHeadLoader, mode: 'api' | 'worker') {
  return new PayslipDocumentOwnerPolicy(load, mode);
}

const head = (status: PayslipOwnerHead['status']): PayslipOwnerHead => ({
  tenantId: SCOPE.tenantId,
  organizationId: SCOPE.organizationId,
  status,
});

describe('PayslipDocumentOwnerPolicy', () => {
  it('U1 only the render job stores a payslip file and no route reads it', async () => {
    const load = vi.fn(
      (): Promise<PayslipOwnerHead | undefined> => Promise.resolve(head('published')),
    );
    const api = policy(load, 'api');
    expect(await api.resource(SCOPE, PAYSLIP)).toBeNull();
    expect(await api.allowsSystemActor(SCOPE, PAYSLIP, RENDERER)).toBe(false);
    expect(load).not.toHaveBeenCalled();

    const worker = policy(load, 'worker');
    expect(await worker.resource(SCOPE, PAYSLIP)).toEqual({
      tenantId: SCOPE.tenantId,
      organizationId: SCOPE.organizationId,
      ownerUserId: null,
      sodUserIds: [],
    });
    expect(load).not.toHaveBeenCalled();
    expect(await worker.allowsSystemActor(SCOPE, PAYSLIP, RENDERER)).toBe(true);
    expect(load).toHaveBeenCalledWith(SCOPE, PAYSLIP, undefined);

    const otherJob = policy(
      () => Promise.resolve(head('published')),
      'worker',
    );
    expect(
      await otherJob.allowsSystemActor(SCOPE, PAYSLIP, {
        kind: 'system',
        id: 'system:invoice-render',
      }),
    ).toBe(false);
    expect(await otherJob.canAttach(SCOPE, PAYSLIP)).toBe(false);
    expect(await otherJob.allowedMime).toEqual(['application/pdf']);

    const userLoad = vi.fn(() => Promise.resolve(head('published')));
    expect(
      await policy(userLoad, 'worker').allowsSystemActor(SCOPE, PAYSLIP, {
        kind: 'user',
        id: '44444444-4444-4444-8444-444444444444',
      }),
    ).toBe(false);
    expect(userLoad).not.toHaveBeenCalled();

    const final = vi.fn(() => Promise.resolve(head('final')));
    expect(await policy(final, 'worker').allowsSystemActor(SCOPE, PAYSLIP, RENDERER)).toBe(false);

    const none = vi.fn((): Promise<PayslipOwnerHead | undefined> => Promise.resolve(undefined));
    expect(await policy(none, 'worker').allowsSystemActor(SCOPE, PAYSLIP, RENDERER)).toBe(false);
  });
});
