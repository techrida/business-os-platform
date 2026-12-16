// Unit tests of the payroll locked-run registry (P7 F28; test L1, R-47). Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll/config/payroll-locked-check.test.ts
import { describe, expect, it } from 'vitest';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { PayrollError } from './payroll-components.service.js';
import { PayrollLockedCheck } from './payroll-locked-check.js';

const tx = {} as DbTransaction;
const scope: TxScope = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
};

describe('payroll locked-run registry (F28)', () => {
  it('L1 the locked-run registry answers from its registered checks', async () => {
    const check = new PayrollLockedCheck();
    await expect(check.lockedFrom(tx, scope, '2026-06-01')).resolves.toBe(false);
    await expect(check.assertOpen(tx, scope, '2026-06-01')).resolves.toBeUndefined();

    check.register(() => Promise.resolve(false));
    check.register((_t, _s, fromDate) => Promise.resolve(fromDate <= '2026-06-30'));
    await expect(check.lockedFrom(tx, scope, '2026-06-01')).resolves.toBe(true);
    await expect(check.lockedFrom(tx, scope, '2026-07-01')).resolves.toBe(false);

    let thrown: unknown;
    try {
      await check.assertOpen(tx, scope, '2026-06-01');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PayrollError);
    if (!(thrown instanceof PayrollError)) throw thrown;
    expect(thrown.code).toBe('payroll_version_overlaps_locked_run');
    expect(thrown.getResponse()).toEqual({
      code: 'payroll_version_overlaps_locked_run',
      message: 'A locked payroll run already covers 2026-06-01 or a later day',
      details: { effectiveFrom: '2026-06-01' },
    });
  });
});
