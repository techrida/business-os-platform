// Integration tests of the payroll-register reopen hook (P7 H23, W7 and W8). Real Postgres, migrations and services;
// the attendance reads are fixtures (see payroll-inputs.test-support.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll-inputs/register-reopen.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { PayrollRegisterDetailDto } from '@bos/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withTx, type DbTransaction } from '../../platform/db/tx';
import { LockedByDefaultRunStatus } from './payroll-run-status.port';
import { PayrollInputsPort } from './payroll-inputs.port';
import { buildPayrollWorld, type PayrollWorld } from './payroll-inputs.test-support';
import { RegisterReopenListener } from './register-reopen.listener';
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

describe('payroll register reopen', () => {
  it('W7 an approved reopen makes version 2 and keeps version 1', async () => {
    const locked = await lockedRegister(world);
    world.as('UF');
    const { scope, actor } = world.caller.current();
    const listener = new RegisterReopenListener(new LockedByDefaultRunStatus());
    await withTx(world.db, scope, actor, async (tx) => {
      await listener.onReopened(tx, scope, world.P.id, 'register_only', 'Wrong overtime');
    });

    const r1 = await world.registers.detail(locked.id);
    expect(r1).toMatchObject({ status: 'superseded', reopenReason: 'Wrong overtime' });
    expect(r1.lines).toEqual(locked.lines);

    const listed = await world.registers.list({
      periodId: world.P.id,
      limit: 25,
      offset: 0,
    });
    expect(listed.total).toBe(2);
    expect(listed.items).toHaveLength(2);
    const versions = listed.items
      .map((r) => [r.versionNo, r.status])
      .sort((a, b) => Number(a[0]) - Number(b[0]));
    expect(versions).toEqual([
      [1, 'superseded'],
      [2, 'draft'],
    ]);
    const r2Summary = listed.items.find((r) => r.versionNo === 2)!;
    const r2 = await world.registers.detail(r2Summary.id);
    expect(r2).toMatchObject({ versionNo: 2, status: 'draft' });
    expect(r2.lines).toEqual([]);

    world.as('UH');
    const rebuilt = await world.registers.rebuild(r2.id, { expectedVersion: r2.version });
    expect(rebuilt.lines.length).toBeGreaterThan(0);
    expect(rebuilt.status).toBe('draft');
  });

  it('W8 a consumed register vetoes the reopen', async () => {
    const locked = await lockedRegister(world);
    const port = new PayrollInputsPort(world.audit);
    world.as('UF');
    const { scope, actor } = world.caller.current();
    const financeRef = randomUUID();
    await withTx(world.db, scope, actor, async (tx) => {
      await port.markConsumed(tx, scope, locked.id, financeRef);
    });

    const listener = new RegisterReopenListener(new LockedByDefaultRunStatus());
    const notLocked = new RegisterReopenListener({
      isRunLocked: () => Promise.resolve(false),
    });
    const canReopen = (l: RegisterReopenListener, periodId: string) =>
      withTx(world.db, scope, actor, (tx: DbTransaction) =>
        l.canReopen(tx, scope, periodId, 'register_only'),
      );

    await expect(canReopen(listener, world.P.id)).resolves.toMatchObject({
      ok: false,
      code: 'register_consumed',
    });
    await expect(canReopen(notLocked, world.P.id)).resolves.toEqual({ ok: true });
    await expect(canReopen(listener, world.Q.id)).resolves.toEqual({ ok: true });
  });
});
