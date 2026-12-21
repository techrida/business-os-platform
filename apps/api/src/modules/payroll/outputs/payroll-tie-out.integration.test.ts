// Integration tests of tie-out T11 (P7 unit F32) on a real Postgres database.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/outputs/payroll-tie-out.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  advanceLedgerEntries,
  glAccountRoles,
  journalLines,
  payrollRuns,
  payslips,
  scoped,
  travelAdvances,
} from '@bos/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { outstandingByAdvance } from '../../expenses/advances/advances.balances';
import {
  createPayrollOutputsFixture,
  type PayrollOutputsFixture,
  type RunFixture,
} from './payroll-outputs.fixture';

let f: PayrollOutputsFixture;

async function t11(asOf = f.today) {
  const check = f.harness.tieOutRegistry.get('T11');
  if (check === undefined) throw new Error('T11 is not registered');
  return f.read((tx) => check.run(tx, f.scope, asOf));
}

const payRun = (run: RunFixture) => f.payRun(run, { referencePrefix: 'T11' });

beforeAll(async () => {
  f = await createPayrollOutputsFixture();
}, 240_000);

afterAll(async () => {
  await f?.close();
});

describe('tie-out T11', () => {
  it('T1 T11 holds after lock, batch and payment', async () => {
    const run = await f.createLockedRun({ withRecovery: true });
    await f.harness.postAll(f.world);
    const afterLock = await t11();
    expect(afterLock).toMatchObject({ left: '75000.00', right: '75000.00', explainedBy: null });
    const slips = await f.read((tx) =>
      tx
        .select()
        .from(payslips)
        .where(scoped(f.scope).where(payslips, eq(payslips.runId, run.runId))),
    );
    const unpaid = slips
      .filter((slip) => slip.paidPayoutId === null)
      .reduce((sum, slip) => sum + Number(slip.net), 0)
      .toFixed(2);
    expect(unpaid).toBe('75000.00');
    await payRun(run);
    await f.harness.postAll(f.world);
    const afterConfirm = await t11();
    expect(afterConfirm).toMatchObject({ left: '0.00', right: '0.00', explainedBy: null });
  });

  it('T2 written-off and recovered advances agree between People and the books', async () => {
    const run = await f.createLockedRun({ withRecovery: true });
    const advance = await f.seedDisbursedAdvance(f.employees.E2, '2000.00');
    await f.setSetting('expense.advance.write_off_enabled', true);
    const [advanceRow] = await f.read((tx) =>
      tx
        .select()
        .from(travelAdvances)
        .where(scoped(f.scope).where(travelAdvances, eq(travelAdvances.id, advance.id))),
    );
    await f.asUser('founder1', () =>
      f.advances.writeOff(
        advance.id,
        {
          expectedVersion: advanceRow!.version,
          amountNpr: '2000.00',
          reason: 'Lost receipt',
        },
        randomUUID(),
      ),
    );
    await f.setSetting('expense.advance.write_off_enabled', false);
    await f.harness.postAll(f.world);
    const result = await t11();
    expect(result.left).toBe(result.right);
    expect(result.explainedBy).toBeNull();
    const [role] = await f.read((tx) =>
      tx
        .select({ glAccountId: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(
          scoped(f.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, 'employee_advances')),
        ),
    );
    const lines = await f.read((tx) =>
      tx
        .select({ debitNpr: journalLines.debitNpr, creditNpr: journalLines.creditNpr })
        .from(journalLines)
        .where(
          scoped(f.scope).where(journalLines, eq(journalLines.glAccountId, role!.glAccountId)),
        ),
    );
    const ledger = lines
      .reduce((sum, line) => sum + Number(line.debitNpr) - Number(line.creditNpr), 0)
      .toFixed(2);
    expect(ledger).toBe('0.00');
    const balances = await f.read((tx) => outstandingByAdvance(tx, f.scope, { asOf: f.today }));
    const open = [...balances.values()]
      .filter((value) => Number(value) > 0)
      .reduce((sum, value) => sum + Number(value), 0)
      .toFixed(2);
    expect(open).toBe('0.00');
    const entries = await f.read((tx) =>
      tx
        .select()
        .from(advanceLedgerEntries)
        .where(
          scoped(f.scope).where(
            advanceLedgerEntries,
            eq(advanceLedgerEntries.advanceId, run.advance!.id),
          ),
        ),
    );
    expect(entries.some((entry) => entry.entryKind === 'payroll_recovered')).toBe(true);
  });

  it('T3 a superseded run not yet locked again is explained', async () => {
    const run = await f.createLockedRun({ withRecovery: true });
    await f.harness.postAll(f.world);
    const [before] = await f.read((tx) =>
      tx.select().from(payrollRuns).where(eq(payrollRuns.id, run.runId)),
    );
    await f.asUser('prep1', () =>
      f.runs.supersede(
        run.runId,
        { expectedVersion: before!.version, reason: 'Correct the month' },
        randomUUID(),
      ),
    );
    const requested = (
      await f.read((tx) => tx.select().from(payrollRuns).where(eq(payrollRuns.id, run.runId)))
    )[0]!;
    await f.approveRequest(requested.approvalRequestId!);
    const beforeV2 = await t11();
    expect(beforeV2.explainedBy).toContain(`Payroll run ${run.runId}`);
    const [v2] = await f.read((tx) =>
      tx
        .select()
        .from(payrollRuns)
        .where(
          scoped(f.scope).where(
            payrollRuns,
            and(
              eq(payrollRuns.fiscalPeriodId, run.periodId),
              eq(payrollRuns.kind, 'regular'),
              eq(payrollRuns.runVersion, 2),
            ),
          ),
        ),
    );
    await f.lockExistingRun(v2!.id);
    const afterV2 = await t11();
    expect(afterV2.explainedBy).toBeNull();
  });
});
