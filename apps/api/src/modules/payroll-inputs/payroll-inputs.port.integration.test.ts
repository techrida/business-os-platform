// Integration tests of PayrollInputsPort (P7 H23, W9): the locked register Finance reads, consume exactly once and
// advance recovery. Real Postgres, migrations and services; the attendance reads are fixtures and the advance
// recorder is the test world's recording fake.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll-inputs/payroll-inputs.port.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { PayrollRegisterDetailDto } from '@bos/contracts';
import { payrollInputRegisters, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { READ_ONLY, withTx } from '../../platform/db/tx';
import { PayrollInputsPort } from './payroll-inputs.port';
import { buildPayrollWorld, type PayrollWorld } from './payroll-inputs.test-support';
import { buildLockedRegisterFixture } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: PayrollWorld;

beforeEach(async () => {
  world = await buildPayrollWorld();
});

afterEach(async () => {
  await world.close();
});

const lockedRegister = async (w: PayrollWorld): Promise<PayrollRegisterDetailDto> =>
  (await buildLockedRegisterFixture(w)).locked;

describe('payroll-inputs port', () => {
  it('W9 the port returns the locked register and marks it consumed and recovered', async () => {
    const locked = await lockedRegister(world);
    const port = new PayrollInputsPort(world.audit);
    port.registerAdvanceRecovery(world.advancesReal);
    expect(() => port.registerAdvanceRecovery(world.advancesReal)).toThrow(
      'payroll inputs: advance recovery already registered',
    );
    const unregistered = new PayrollInputsPort(world.audit);
    world.as('UF');
    const { scope, actor } = world.caller.current();

    const register = await withTx(
      world.db,
      scope,
      actor,
      async (tx) => await port.getLockedRegister(tx, scope, world.P.periodStart, world.P.periodEnd),
      READ_ONLY,
    );
    expect(register).not.toBeNull();
    expect(register).toMatchObject({
      id: locked.id,
      periodId: world.P.id,
      periodStart: world.P.periodStart,
      periodEnd: world.P.periodEnd,
      versionNo: 1,
      sourceDigest: locked.sourceDigest,
    });
    expect(register?.lines).toHaveLength(locked.lines.length);
    expect(register?.exceptions.find((e) => e.code === 'no_join_date')).toMatchObject({
      waived: true,
    });

    const onQ = await withTx(
      world.db,
      scope,
      actor,
      async (tx) => await port.getLockedRegister(tx, scope, world.Q.periodStart, world.Q.periodEnd),
      READ_ONLY,
    );
    expect(onQ).toBeNull();

    const financeRef = randomUUID();
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markConsumed(tx, scope, locked.id, financeRef);
    });
    const afterFirst = await world.db
      .select({ version: payrollInputRegisters.version })
      .from(payrollInputRegisters)
      .where(scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, locked.id)));
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markConsumed(tx, scope, locked.id, financeRef);
    });
    const afterSecond = await world.db
      .select({ version: payrollInputRegisters.version })
      .from(payrollInputRegisters)
      .where(scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, locked.id)));
    expect(afterSecond[0]?.version).toBe(afterFirst[0]?.version);

    const consumedAudit = await world.ownerPool.query<{ meta: { financeRefId: string } }>(
      `SELECT meta FROM audit.audit_events
        WHERE entity_id = $1 AND action = 'payroll_input.register.consumed'`,
      [locked.id],
    );
    expect(consumedAudit.rows).toHaveLength(1);
    expect(consumedAudit.rows[0]?.meta.financeRefId).toBe(financeRef);

    await expect(
      withTx(world.db, scope, actor, async (tx) => {
        await port.markConsumed(tx, scope, locked.id, randomUUID());
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'register_consumed' } });

    const recoveryLine = locked.lines.find((l) => l.kind === 'advance_recovery')!;
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markRecovered(tx, scope, recoveryLine.id, '5000.00');
    });
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markRecovered(tx, scope, recoveryLine.id, '5000.00');
    });
    expect(world.advancesReal.calls).toHaveLength(2);
    for (const call of world.advancesReal.calls) {
      expect(call).toEqual({
        advanceId: 'a1',
        payrollInputLineId: recoveryLine.id,
        amountNpr: '5000.00',
        entryDate: world.P.periodEnd,
      });
    }

    const periodLine = locked.lines.find((l) => l.kind === 'period_days')!;
    await expect(
      withTx(world.db, scope, actor, async (tx) => {
        await port.markRecovered(tx, scope, periodLine.id, '1.00');
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'line_not_recoverable' } });
    await expect(
      withTx(world.db, scope, actor, async (tx) => {
        await port.markRecovered(tx, scope, recoveryLine.id, '6000.00');
      }),
    ).rejects.toMatchObject({ status: 400, response: { code: 'bad_request' } });
    await expect(
      withTx(world.db, scope, actor, async (tx) => {
        await unregistered.markRecovered(tx, scope, recoveryLine.id, '5000.00');
      }),
    ).rejects.toThrow('payroll inputs: advance recovery is not registered in this process');
  });
});
