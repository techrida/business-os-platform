// Integration tests of payroll manual inputs (P7 H23, W1). Real Postgres, migrations, services and audit; the caller
// is a fake and the attendance reads are fixtures (see payroll-inputs.test-support.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll-inputs/manual-inputs.integration.test.ts
import 'reflect-metadata';

import { payrollInputRegisters } from '@bos/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import { buildPayrollWorld, type PayrollWorld } from './payroll-inputs.test-support';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: PayrollWorld;

beforeEach(async () => {
  world = await buildPayrollWorld();
});

afterEach(async () => {
  await world.close();
});

describe('payroll manual inputs', () => {
  it('W1 manual inputs: enter, approve by another person, cancel; locked period refused', async () => {
    world.as('UH');
    const created = await world.manualInputs.create({
      employeeId: world.employees.E1,
      periodId: world.Q.id,
      kind: 'deduction',
      amountNpr: '250.00',
      reason: 'Uniform',
    });
    expect(created).toMatchObject({
      status: 'draft',
      enteredBy: world.users.UH,
      employeeId: world.employees.E1,
      periodId: world.Q.id,
      kind: 'deduction',
      amountNpr: '250.00',
      approvedBy: null,
      employee: { id: world.employees.E1, employeeNo: 'E-001' },
    });

    await expect(
      world.manualInputs.approve(created.id, { expectedVersion: created.version }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'creator_cannot_approve' } });

    world.as('UF');
    const approved = await world.manualInputs.approve(created.id, {
      expectedVersion: created.version,
    });
    expect(approved).toMatchObject({
      status: 'approved',
      approvedBy: world.users.UF,
      version: created.version + 1,
    });
    expect(approved.approvedAt).not.toBeNull();

    await expect(
      world.manualInputs.approve(created.id, { expectedVersion: approved.version }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'manual_input_not_editable' } });

    world.as('UH');
    const cancelled = await world.manualInputs.cancel(created.id, {
      expectedVersion: approved.version,
    });
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      approvedBy: null,
      approvedAt: null,
    });

    await withTx(world.ownerDb, world.scope, systemActor('test'), async (tx) => {
      await tx.insert(payrollInputRegisters).values({
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        periodId: world.P.id,
        builtBy: world.users.UH,
        status: 'locked',
        lockedAt: new Date('2026-12-16T06:00:00Z'),
        lockedBy: world.users.UH,
        sourceDigest: 'd',
      });
    });
    await expect(
      world.manualInputs.create({
        employeeId: world.employees.E1,
        periodId: world.P.id,
        kind: 'deduction',
        amountNpr: '100.00',
        reason: 'Locked period',
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'register_locked' } });
  });
});
