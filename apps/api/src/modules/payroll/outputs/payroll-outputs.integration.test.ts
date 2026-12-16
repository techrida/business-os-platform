// Integration tests of payroll outputs (P7 unit F32): the run journal, salary batch, proofs, recoveries,
// supersede refusals and statutory reports on a real Postgres database.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/outputs/payroll-outputs.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { Readable } from 'node:stream';

import {
  advanceLedgerEntries,
  createStaffUser,
  createTenantWithEntity,
  documents,
  documentVersions,
  expensePaymentHandoffs,
  glAccountRoles,
  journalLines,
  journals,
  payoutBatches,
  payoutLines,
  payoutProofs,
  payouts,
  payrollRuns,
  payslips,
  postingEvents,
  scoped,
} from '@bos/db';
import { ForbiddenException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { and, eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { CAN_KEY } from '../../../platform/authz/decorators';
import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';
import {
  bindIdentity,
  bindPrincipal,
  currentPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { outstandingByAdvance } from '../../expenses/advances/advances.balances';
import { PayrollOutputsController } from './payroll-outputs.controller';
import { PayrollOutputsService } from './payroll-outputs.service';
import {
  createPayrollOutputsFixture,
  type PayrollOutputsFixture,
  type RunFixture,
} from './payroll-outputs.fixture';

let f: PayrollOutputsFixture;

const errorOf = (error: unknown) => {
  if (typeof error === 'object' && error !== null && 'getResponse' in error) {
    const response = (error as { getResponse: () => unknown }).getResponse();
    if (typeof response === 'object' && response !== null)
      return response as Record<string, unknown>;
  }
  if (typeof error === 'object' && error !== null && 'response' in error) {
    const response = (error as { response?: unknown }).response;
    if (typeof response === 'object' && response !== null)
      return response as Record<string, unknown>;
  }
  return {};
};
const statusOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'getStatus' in error
    ? (error as { getStatus: () => number }).getStatus()
    : typeof error === 'object' && error !== null && 'status' in error
      ? (error as { status: number }).status
      : 0;

async function rejectOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

const runRow = async (runId: string) => {
  const [row] = await f.read((tx) =>
    tx
      .select()
      .from(payrollRuns)
      .where(scoped(f.scope).where(payrollRuns, eq(payrollRuns.id, runId))),
  );
  if (row === undefined) throw new Error(`run ${runId} not found`);
  return row;
};

const proofBytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1015, 0x20)]);

async function uploadProof(runId: string, name = 'bank-confirmation.pdf') {
  const created = await f.asUser('prep1', () =>
    f.outputs.createProofFile(runId, {
      filename: name,
      declaredMime: 'application/pdf',
      sizeBytes: proofBytes.length,
    }),
  );
  const version = await f.asUser('prep1', () =>
    f.outputs.receiveProofFile(
      runId,
      created.documentId,
      created.versionId,
      Readable.from(proofBytes),
      proofBytes.length,
    ),
  );
  await f.markVersionClean(created.documentId, version.id);
  return created;
}

let mainRun: RunFixture;
let mainBatch: {
  id: string;
  version: number;
  payouts: { id: string; employeeId: string | null; version: number }[];
};
let mainProofDocumentId = '';
let calculatedRun: RunFixture;

beforeAll(async () => {
  f = await createPayrollOutputsFixture();
}, 240_000);

afterAll(async () => {
  await f?.close();
});

describe('journal', () => {
  it('J1 a locked run posts one journal with no employee', async () => {
    mainRun = await f.createLockedRun({ withRecovery: true });
    const posted = await f.harness.postAll(f.world);
    const runEvents = await f.read((tx) =>
      tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          scoped(f.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'payroll_run'),
              eq(postingEvents.sourceId, mainRun.runId),
              eq(postingEvents.event, 'finance.payroll_run.locked'),
            ),
          ),
        ),
    );
    expect(runEvents).toHaveLength(1);
    expect(posted[runEvents[0]!.id]).toBe('posted');
    const rows = await f.read((tx) =>
      tx
        .select()
        .from(journals)
        .where(scoped(f.scope).where(journals, eq(journals.sourceId, mainRun.runId))),
    );
    expect(rows).toHaveLength(1);
    const journal = rows[0]!;
    expect(journal.sourceType).toBe('payroll_run');
    const lines = await f.read((tx) =>
      tx
        .select()
        .from(journalLines)
        .where(scoped(f.scope).where(journalLines, eq(journalLines.journalId, journal.id))),
    );
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.employeeId).toBeNull();
      expect(line.customerPartyId).toBeNull();
      expect(line.vendorPartyId).toBeNull();
    }
    const roleAccount = async (roleKey: string) => {
      const [role] = await f.read((tx) =>
        tx
          .select({ glAccountId: glAccountRoles.glAccountId })
          .from(glAccountRoles)
          .where(scoped(f.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, roleKey))),
      );
      if (role === undefined) throw new Error(`no role ${roleKey}`);
      return role.glAccountId;
    };
    const salaryAccount = await roleAccount('salary_payable');
    const advancesAccount = await roleAccount('employee_advances');
    const creditOn = (accountId: string) =>
      lines
        .filter((line) => line.glAccountId === accountId)
        .reduce((sum, line) => sum + Number(line.creditNpr), 0)
        .toFixed(2);
    const slips = await f.read((tx) =>
      tx
        .select({ net: payslips.net, status: payslips.status })
        .from(payslips)
        .where(scoped(f.scope).where(payslips, eq(payslips.runId, mainRun.runId))),
    );
    expect(slips.every((slip) => slip.status === 'final')).toBe(true);
    const netSum = slips.reduce((sum, slip) => sum + Number(slip.net), 0).toFixed(2);
    expect(netSum).toBe('75000.00');
    expect(creditOn(salaryAccount)).toBe(netSum);
    expect(creditOn(advancesAccount)).toBe('4000.00');
  });
});

describe('salary batch', () => {
  it('B1 one batch pays every payslip; its total is net pay', async () => {
    const run = await runRow(mainRun.runId);
    const body = {
      expectedVersion: run.version,
      fromBankAccountId: f.banks.pay,
      paidOn: mainRun.endDate,
    };
    const key = randomUUID();
    const created = await f.asUser('prep1', () =>
      f.outputs.createPayoutBatch(mainRun.runId, body, key),
    );
    expect(created).toMatchObject({
      containsSalary: true,
      totalAmount: '75000.00',
      payoutCount: 2,
    });
    expect(created.payouts).toHaveLength(2);
    const sortedPayouts = [...created.payouts].sort((a, b) =>
      (a.employeeId ?? '').localeCompare(b.employeeId ?? ''),
    );
    const byEmployee = new Map(sortedPayouts.map((p) => [p.employeeId, p]));
    expect(byEmployee.get(f.employees.E1)?.payeeBankLast4).toBe('1111');
    expect(byEmployee.get(f.employees.E1)?.amount).toBe('45000.00');
    expect(byEmployee.get(f.employees.E2)?.payeeBankLast4).toBe('2222');
    expect(byEmployee.get(f.employees.E2)?.amount).toBe('30000.00');
    for (const payout of sortedPayouts) {
      expect(payout).toMatchObject({
        payeeKind: 'employee',
        payrollRunId: mainRun.runId,
        method: 'bank_transfer',
      });
      const lines = await f.read((tx) =>
        tx.select().from(payoutLines).where(eq(payoutLines.payoutId, payout.id)),
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ sourceKind: 'payslip' });
      expect(lines[0]!.payslipId).not.toBeNull();
    }
    const replay = await f.asUser('prep1', () =>
      f.outputs.createPayoutBatch(mainRun.runId, body, key),
    );
    expect(replay.id).toBe(created.id);
    const payoutRows = await f.read((tx) =>
      tx
        .select()
        .from(payouts)
        .where(scoped(f.scope).where(payouts, eq(payouts.payrollRunId, mainRun.runId))),
    );
    expect(payoutRows).toHaveLength(2);
    const audits = await f.audit.list(f.scope, {
      action: 'payroll.payout_batch.created',
      entityType: 'payroll_runs',
      entityId: mainRun.runId,
      limit: 10,
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({
      batchId: created.id,
      batchNumber: created.number,
      payoutCount: 2,
    });
    mainBatch = {
      id: created.id,
      version: created.version,
      payouts: sortedPayouts.map((p) => ({
        id: p.id,
        employeeId: p.employeeId,
        version: p.version,
      })),
    };
  });

  it('L1 supersede is refused while a salary payment is recorded', async () => {
    const before = await runRow(mainRun.runId);
    const error = await rejectOf(
      f.asUser('prep1', () =>
        f.runs.supersede(
          mainRun.runId,
          { expectedVersion: before.version, reason: 'Correct the month' },
          randomUUID(),
        ),
      ),
    );
    expect(statusOf(error)).toBe(409);
    expect(errorOf(error).code).toBe('payroll_run_paid');
    expect((await runRow(mainRun.runId)).status).toBe('locked');
  });

  it('B2 export, proof, confirm: payslips paid and salary payable cleared', async () => {
    const proof = await uploadProof(mainRun.runId);
    mainProofDocumentId = proof.documentId;
    const linked = await f.asUser('prep1', () =>
      f.outputs.linkProof(mainRun.runId, { documentId: proof.documentId }, randomUUID()),
    );
    expect(linked.withoutProofCount).toBe(0);
    const batch = await f.read((tx) =>
      tx.select().from(payoutBatches).where(eq(payoutBatches.id, mainBatch.id)),
    );
    expect(batch).toHaveLength(1);
    expect(batch[0]!.version).toBe(1);
    const exported = await f.asUser('founder1', () =>
      f.batches.export(mainBatch.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(exported.status).toBe('exported');
    expect(exported.exportDocumentId).not.toBeNull();
    const results = mainBatch.payouts.map((payout, index) => ({
      payoutId: payout.id,
      outcome: 'paid' as const,
      bankReference: `SAL-${String(index + 1).padStart(3, '0')}`,
    }));
    const confirmed = await f.asUser('conf1', () =>
      f.batches.confirm(mainBatch.id, { expectedVersion: exported.version, results }, randomUUID()),
    );
    expect(confirmed.status).toBe('confirmed');
    const payoutRows = await f.read((tx) =>
      tx
        .select()
        .from(payouts)
        .where(scoped(f.scope).where(payouts, eq(payouts.payrollRunId, mainRun.runId))),
    );
    expect(payoutRows.every((row) => row.status === 'confirmed')).toBe(true);
    const slips = await f.read((tx) =>
      tx
        .select()
        .from(payslips)
        .where(scoped(f.scope).where(payslips, eq(payslips.runId, mainRun.runId))),
    );
    expect(slips.every((slip) => slip.paidPayoutId !== null)).toBe(true);
    const salaryEvents = await f.read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          scoped(f.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'employee_payout'),
              inArray(
                postingEvents.sourceId,
                payoutRows.map((row) => row.id),
              ),
            ),
          ),
        ),
    );
    expect(salaryEvents).toHaveLength(2);
    for (const event of salaryEvents) {
      expect(event.event).toBe('finance.employee_payout.confirmed');
      const payload = event.payload as {
        components: { key: string }[];
        party?: unknown;
      };
      expect(payload.components).toHaveLength(1);
      expect(payload.components[0]?.key).toBe('salary');
      expect(payload.party).toBeUndefined();
    }
    await f.harness.postAll(f.world);
    const [role] = await f.read((tx) =>
      tx
        .select({ glAccountId: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(scoped(f.scope).where(glAccountRoles, eq(glAccountRoles.roleKey, 'salary_payable'))),
    );
    const lines = await f.read((tx) =>
      tx
        .select({ debitNpr: journalLines.debitNpr, creditNpr: journalLines.creditNpr })
        .from(journalLines)
        .where(
          scoped(f.scope).where(journalLines, eq(journalLines.glAccountId, role!.glAccountId)),
        ),
    );
    const balance = lines
      .reduce((sum, line) => sum + Number(line.creditNpr) - Number(line.debitNpr), 0)
      .toFixed(2);
    expect(balance).toBe('0.00');
    const csv = await f.readDocumentText(exported.exportDocumentId!);
    expect(csv).toContain('1111');
    expect(csv).toContain('2222');
    expect(csv).not.toContain('0012345678901111');
    expect(csv).not.toContain('0012345678902222');
  });

  it('B6 a retried proof link writes nothing new', async () => {
    const linked = await f.asUser('prep1', () =>
      f.outputs.linkProof(mainRun.runId, { documentId: mainProofDocumentId }, randomUUID()),
    );
    expect(linked.runId).toBe(mainRun.runId);
    const proofs = await f.read((tx) =>
      tx
        .select()
        .from(payoutProofs)
        .where(
          scoped(f.scope).where(payoutProofs, eq(payoutProofs.documentId, mainProofDocumentId)),
        ),
    );
    expect(proofs).toHaveLength(2);
    const audits = await f.audit.list(f.scope, {
      action: 'payroll.payout_proof.linked',
      entityType: 'payroll_runs',
      entityId: mainRun.runId,
      limit: 10,
    });
    expect(audits.at(-1)?.after).toMatchObject({ documentId: mainProofDocumentId, payoutCount: 0 });
  });

  it('B7 a run proof cannot pay another run', async () => {
    const run2 = await f.createLockedRun();
    const version = (await runRow(run2.runId)).version;
    const batch = await f.asUser('prep1', () =>
      f.outputs.createPayoutBatch(
        run2.runId,
        { expectedVersion: version, fromBankAccountId: f.banks.pay, paidOn: run2.endDate },
        randomUUID(),
      ),
    );
    const error = await rejectOf(
      f.asUser('prep1', () =>
        f.outputs.linkProof(run2.runId, { documentId: mainProofDocumentId }, randomUUID()),
      ),
    );
    expect(statusOf(error)).toBe(422);
    expect(errorOf(error).code).toBe('PAYOUT_PROOF_INVALID');
    const proofs = await f.read((tx) =>
      tx
        .select()
        .from(payoutProofs)
        .where(
          scoped(f.scope).where(
            payoutProofs,
            inArray(
              payoutProofs.payoutId,
              batch.payouts.map((payout) => payout.id),
            ),
          ),
        ),
    );
    expect(proofs).toEqual([]);
  });

  it('B8 an ordinary employee proof cannot pay a salary', async () => {
    const documentId = randomUUID();
    const versionId = randomUUID();
    await f.read(async (tx) => {
      await tx.insert(documents).values({
        id: documentId,
        ...f.scope,
        ownerType: 'employee_payout',
        ownerId: f.employees.E1,
      });
      await tx.insert(documentVersions).values({
        id: versionId,
        ...f.scope,
        documentId,
        version: 1,
        filename: 'ordinary.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 1024,
        storageKey: `${f.scope.tenantId}/${versionId}`,
        status: 'clean',
      });
    });
    const [payout] = await f.read((tx) =>
      tx
        .select()
        .from(payouts)
        .where(scoped(f.scope).where(payouts, eq(payouts.payrollRunId, mainRun.runId)))
        .limit(1),
    );
    const error = await rejectOf(
      f.withTxAs('prep1', (tx) =>
        f.payouts.linkProofs(
          tx,
          f.scope,
          { kind: 'user', id: f.users.prep1.id, correlationId: randomUUID() },
          payout!,
          [documentId],
        ),
      ),
    );
    expect(statusOf(error)).toBe(422);
    expect(errorOf(error).code).toBe('PAYOUT_PROOF_INVALID');
    const proofs = await f.read((tx) =>
      tx
        .select()
        .from(payoutProofs)
        .where(scoped(f.scope).where(payoutProofs, eq(payoutProofs.documentId, documentId))),
    );
    expect(proofs).toEqual([]);
  });

  it('B5 a payout mixing salary and other lines is refused at confirm', async () => {
    const run = await f.createLockedRun();
    const [slip] = await f.read((tx) =>
      tx
        .select()
        .from(payslips)
        .where(
          scoped(f.scope).where(
            payslips,
            and(eq(payslips.runId, run.runId), eq(payslips.employeeId, f.employees.E1)),
          ),
        ),
    );
    if (slip === undefined) throw new Error('no E1 payslip');
    const handoffId = randomUUID();
    const payoutId = randomUUID();
    const proofDocId = randomUUID();
    await f.read(async (tx) => {
      await tx.insert(expensePaymentHandoffs).values({
        id: handoffId,
        ...f.scope,
        kind: 'expense_reimbursement',
        sourceType: 'expense_claim',
        sourceId: randomUUID(),
        employeeId: f.employees.E1,
        direction: 'pay_employee',
        amountNpr: '1.00',
        status: 'open',
      });
      await tx.insert(payouts).values({
        id: payoutId,
        ...f.scope,
        payeeKind: 'employee',
        employeeId: f.employees.E1,
        payrollRunId: run.runId,
        direction: 'pay',
        method: 'bank_transfer',
        fromBankAccountId: f.banks.pay,
        payeeBankLast4: '1111',
        currency: 'NPR',
        amount: (Number(slip.net) + 1).toFixed(2),
        paidOn: f.today,
        status: 'recorded',
        recordedBy: f.users.prep1.id,
      });
      await tx.insert(payoutLines).values([
        {
          ...f.scope,
          payoutId,
          lineNo: 1,
          sourceKind: 'payslip',
          payslipId: slip.id,
          amount: slip.net,
        },
        {
          ...f.scope,
          payoutId,
          lineNo: 2,
          sourceKind: 'people_handoff',
          handoffId,
          amount: '1.00',
        },
      ]);
      await tx.insert(documents).values({
        id: proofDocId,
        ...f.scope,
        ownerType: 'salary_payout',
        ownerId: run.runId,
      });
      await tx.insert(documentVersions).values({
        ...f.scope,
        documentId: proofDocId,
        version: 1,
        filename: 'proof.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 1024,
        storageKey: `${f.scope.tenantId}/${proofDocId}`,
        status: 'clean',
      });
      await tx.insert(payoutProofs).values({
        ...f.scope,
        payoutId,
        documentId: proofDocId,
        createdBy: f.users.prep1.id,
      });
    });
    const error = await rejectOf(
      f.asUser('conf1', () =>
        f.payouts.confirmCommand(payoutId, { expectedVersion: 1 }, randomUUID()),
      ),
    );
    expect(String((error as Error).message ?? '')).toContain(
      `payout ${payoutId} mixes salary and other lines`,
    );
    const [row] = await f.read((tx) => tx.select().from(payouts).where(eq(payouts.id, payoutId)));
    expect(row?.status).toBe('recorded');
  });

  it('B3 refusals', async () => {
    const refusalRun = await f.createLockedRun();
    const version = (await runRow(refusalRun.runId)).version;
    const countPayouts = async () =>
      (
        await f.read((tx) =>
          tx
            .select()
            .from(payouts)
            .where(scoped(f.scope).where(payouts, eq(payouts.payrollRunId, refusalRun.runId))),
        )
      ).length;
    const beforeCount = await countPayouts();
    // (a) not a payroll account
    const a = await rejectOf(
      f.asUser('prep1', () =>
        f.outputs.createPayoutBatch(
          refusalRun.runId,
          { expectedVersion: version, fromBankAccountId: f.banks.ops, paidOn: refusalRun.endDate },
          randomUUID(),
        ),
      ),
    );
    expect(statusOf(a)).toBe(422);
    expect(errorOf(a).code).toBe('BANK_ACCOUNT_INVALID');
    // (b) USD payroll account
    const b = await rejectOf(
      f.asUser('prep1', () =>
        f.outputs.createPayoutBatch(
          refusalRun.runId,
          {
            expectedVersion: version,
            fromBankAccountId: f.banks.usdPay,
            paidOn: refusalRun.endDate,
          },
          randomUUID(),
        ),
      ),
    );
    expect(statusOf(b)).toBe(409);
    expect(errorOf(b).code).toBe('PAYOUT_ACCOUNT_CURRENCY');
    // (g) principal without payroll.payout.read
    const g = await rejectOf(
      f.asUser('accountant1', () =>
        f.outputs.createPayoutBatch(
          refusalRun.runId,
          { expectedVersion: version, fromBankAccountId: f.banks.pay, paidOn: refusalRun.endDate },
          randomUUID(),
        ),
      ),
    );
    expect(statusOf(g)).toBe(403);
    expect(errorOf(g).code).toBe('forbidden');
    expect(await countPayouts()).toBe(beforeCount);

    // (c) an employee to pay has no bank account
    const noBankRun = await f.createLockedRun({ noBankFor: true });
    const noBankVersion = (await runRow(noBankRun.runId)).version;
    const c = await rejectOf(
      f.asUser('prep1', () =>
        f.outputs.createPayoutBatch(
          noBankRun.runId,
          {
            expectedVersion: noBankVersion,
            fromBankAccountId: f.banks.pay,
            paidOn: noBankRun.endDate,
          },
          randomUUID(),
        ),
      ),
    );
    expect(statusOf(c)).toBe(409);
    expect(errorOf(c).code).toBe('EMPLOYEE_BANK_ACCOUNT_MISSING');
    expect(errorOf(c).details).toEqual({ employeeIds: noBankRun.employeeIds.E3 });
    expect(
      (
        await f.read((tx) =>
          tx
            .select()
            .from(payouts)
            .where(scoped(f.scope).where(payouts, eq(payouts.payrollRunId, noBankRun.runId))),
        )
      ).length,
    ).toBe(0);

    // (d) after B1, again
    const mainVersion = (await runRow(mainRun.runId)).version;
    const d = await rejectOf(
      f.asUser('prep1', () =>
        f.outputs.createPayoutBatch(
          mainRun.runId,
          { expectedVersion: mainVersion, fromBankAccountId: f.banks.pay, paidOn: mainRun.endDate },
          randomUUID(),
        ),
      ),
    );
    expect(statusOf(d)).toBe(409);
    expect(errorOf(d).code).toBe('payroll_payouts_exist');

    // (e) a trial run
    const trialRun = await f.createLockedRun({ isTrial: true });
    const trialVersion = (await runRow(trialRun.runId)).version;
    const e = await rejectOf(
      f.asUser('prep1', () =>
        f.outputs.createPayoutBatch(
          trialRun.runId,
          {
            expectedVersion: trialVersion,
            fromBankAccountId: f.banks.pay,
            paidOn: trialRun.endDate,
          },
          randomUUID(),
        ),
      ),
    );
    expect(statusOf(e)).toBe(409);
    expect(errorOf(e).code).toBe('payroll_run_trial');

    // (f) a calculated run
    calculatedRun = await f.createLockedRun({ calculatedOnly: true });
    const calcVersion = (await runRow(calculatedRun.runId)).version;
    const calcRefusal = await rejectOf(
      f.asUser('prep1', () =>
        f.outputs.createPayoutBatch(
          calculatedRun.runId,
          {
            expectedVersion: calcVersion,
            fromBankAccountId: f.banks.pay,
            paidOn: calculatedRun.endDate,
          },
          randomUUID(),
        ),
      ),
    );
    expect(statusOf(calcRefusal)).toBe(409);
    expect(errorOf(calcRefusal).code).toBe('payroll_run_not_locked');
  });

  it('B4 a bounced salary payment can be paid again', async () => {
    const [e2Payout] = await f.read((tx) =>
      tx
        .select()
        .from(payouts)
        .where(
          scoped(f.scope).where(
            payouts,
            and(eq(payouts.payrollRunId, mainRun.runId), eq(payouts.employeeId, f.employees.E2)),
          ),
        ),
    );
    if (e2Payout === undefined) throw new Error('no E2 payout');
    await f.asUser('conf1', () =>
      f.payouts.reverseCommand(
        e2Payout.id,
        { expectedVersion: e2Payout.version, reason: 'Bounced' },
        randomUUID(),
      ),
    );
    const [slip] = await f.read((tx) =>
      tx
        .select()
        .from(payslips)
        .where(
          scoped(f.scope).where(
            payslips,
            and(eq(payslips.runId, mainRun.runId), eq(payslips.employeeId, f.employees.E2)),
          ),
        ),
    );
    expect(slip?.paidPayoutId).toBeNull();
    const events = await f.read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          scoped(f.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'employee_payout'),
              eq(postingEvents.sourceId, e2Payout.id),
              eq(postingEvents.event, 'finance.employee_payout.reversed'),
            ),
          ),
        ),
    );
    expect(events).toHaveLength(1);
    const outputs = await f.asUser('prep1', () => f.outputs.outputs(mainRun.runId));
    expect(outputs.payableCount).toBe(1);
    const version = (await runRow(mainRun.runId)).version;
    const newBatch = await f.asUser('prep1', () =>
      f.outputs.createPayoutBatch(
        mainRun.runId,
        { expectedVersion: version, fromBankAccountId: f.banks.pay, paidOn: f.today },
        randomUUID(),
      ),
    );
    expect(newBatch.payouts).toHaveLength(1);
    expect(newBatch.payouts[0]?.employeeId).toBe(f.employees.E2);
  });

  it('L3 supersede is refused after a confirmed salary payment', async () => {
    const before = await runRow(mainRun.runId);
    const error = await rejectOf(
      f.asUser('prep1', () =>
        f.runs.supersede(
          mainRun.runId,
          { expectedVersion: before.version, reason: 'Correct the month' },
          randomUUID(),
        ),
      ),
    );
    expect(statusOf(error)).toBe(409);
    expect(errorOf(error).code).toBe('payroll_run_paid');
  });
});

describe('recoveries', () => {
  it('K1 each recovery line is recovered once and its People item closed', async () => {
    const run = await f.createLockedRun({ withRecovery: true });
    expect(run.advance).toBeDefined();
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
    const recovered = entries.filter((entry) => entry.entryKind === 'payroll_recovered');
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.amountNpr).toBe('-4000.00');
    const [handoff] = await f.read((tx) =>
      tx
        .select()
        .from(expensePaymentHandoffs)
        .where(eq(expensePaymentHandoffs.id, run.advance!.handoffId)),
    );
    expect(handoff).toMatchObject({
      status: 'done',
      financeReference: `Payroll ${run.periodName}`,
    });
    const outstanding = await f.read((tx) =>
      outstandingByAdvance(tx, f.scope, { advanceIds: [run.advance!.id] }),
    );
    expect(outstanding.get(run.advance!.id)).toBe('0.00');
  });

  it('K2 a run version locked again recovers nothing twice', async () => {
    const run = await f.createLockedRun({ withRecovery: true });
    const advance = run.advance!;
    const before = await runRow(run.runId);
    await f.asUser('prep1', () =>
      f.runs.supersede(
        run.runId,
        { expectedVersion: before.version, reason: 'Correct the month' },
        randomUUID(),
      ),
    );
    const requested = await runRow(run.runId);
    expect(requested.approvalRequestId).not.toBeNull();
    await f.approveRequest(requested.approvalRequestId!);
    const superseded = await runRow(run.runId);
    expect(superseded.status).toBe('superseded');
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
    expect(v2).toBeDefined();
    await f.lockExistingRun(v2!.id);
    const entries = await f.read((tx) =>
      tx
        .select()
        .from(advanceLedgerEntries)
        .where(
          scoped(f.scope).where(
            advanceLedgerEntries,
            eq(advanceLedgerEntries.advanceId, advance.id),
          ),
        ),
    );
    expect(entries.filter((entry) => entry.entryKind === 'payroll_recovered')).toHaveLength(1);
    const [handoff] = await f.read((tx) =>
      tx
        .select()
        .from(expensePaymentHandoffs)
        .where(eq(expensePaymentHandoffs.id, advance.handoffId)),
    );
    expect(handoff?.status).toBe('done');
  });
});

describe('supersede', () => {
  it('L2 a superseded run leaves no payout link behind', async () => {
    const run = await f.createLockedRun();
    const version = (await runRow(run.runId)).version;
    const batch = await f.asUser('prep1', () =>
      f.outputs.createPayoutBatch(
        run.runId,
        { expectedVersion: version, fromBankAccountId: f.banks.pay, paidOn: run.endDate },
        randomUUID(),
      ),
    );
    await f.asUser('prep1', () =>
      f.batches.cancel(batch.id, { expectedVersion: batch.version }, randomUUID()),
    );
    const payoutRows = await f.read((tx) =>
      tx
        .select()
        .from(payouts)
        .where(scoped(f.scope).where(payouts, eq(payouts.payrollRunId, run.runId))),
    );
    for (const payout of payoutRows) {
      const [fresh] = await f.read((tx) =>
        tx.select().from(payouts).where(eq(payouts.id, payout.id)),
      );
      await f.asUser('prep1', () =>
        f.payouts.withdraw(payout.id, { expectedVersion: fresh!.version }, randomUUID()),
      );
    }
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
    const requested = await runRow(run.runId);
    await f.approveRequest(requested.approvalRequestId!);
    const superseded = await runRow(run.runId);
    expect(superseded.status).toBe('superseded');
    const slips = await f.read((tx) =>
      tx
        .select()
        .from(payslips)
        .where(scoped(f.scope).where(payslips, eq(payslips.runId, run.runId))),
    );
    expect(slips.every((slip) => slip.paidPayoutId === null)).toBe(true);
    const livePayouts = await f.read((tx) =>
      tx
        .select()
        .from(payouts)
        .where(
          scoped(f.scope).where(
            payouts,
            and(
              eq(payouts.payrollRunId, run.runId),
              inArray(payouts.status, ['recorded', 'confirmed']),
            ),
          ),
        ),
    );
    expect(livePayouts).toEqual([]);
    const outputs = await f.asUser('prep1', () => f.outputs.outputs(run.runId));
    expect(outputs.status).toBe('superseded');
  });
});

describe('reports', () => {
  it('P1 a statutory report of a locked run, with the not-reviewed flag', async () => {
    await f.setVersionsExample(f.components.versionIds, true);
    const report = await f.asUser('prep1', () =>
      f.outputs.report('ssf_contribution', { runId: mainRun.runId }),
    );
    expect(report.rows).toHaveLength(2);
    expect(report.totals).toEqual({
      gross: '88000.00',
      c_SSF_EE: '8000.00',
      c_SSF_ER: '3200.00',
      total: '11200.00',
    });
    expect(report.isExample).toBe(true);
    const documentId = await f.createAdviserSignoffDocument();
    await f.asUser('founder1', () =>
      f.signoffs.record(
        {
          area: 'payroll',
          adviserName: 'Asha Accountant',
          firm: 'Himal Audit',
          signedOn: f.today,
          documentId,
          covers: [{ table: 'payroll_component_versions', ids: f.components.versionIds }],
        },
        randomUUID(),
      ),
    );
    const cleared = await f.asUser('prep1', () =>
      f.outputs.report('ssf_contribution', { runId: mainRun.runId }),
    );
    expect(cleared.isExample).toBe(false);
  });

  it('P2 export writes an audit row; unknown key and unlocked run are refused', async () => {
    const report = await f.asUser('prep1', () =>
      f.outputs.report('ssf_contribution', { runId: mainRun.runId, export: '1' }),
    );
    expect(report.rows).toHaveLength(2);
    const audits = await f.audit.list(f.scope, {
      action: 'payroll.report.exported',
      entityType: 'payroll_runs',
      entityId: mainRun.runId,
      limit: 10,
    });
    expect(audits).toHaveLength(1);
    const unknown = await rejectOf(
      f.asUser('prep1', () => f.outputs.report('payslips', { runId: mainRun.runId })),
    );
    expect(statusOf(unknown)).toBe(404);
    expect(errorOf(unknown).code).toBe('payroll_report_unknown');
    const unlocked = await rejectOf(
      f.asUser('prep1', () => f.outputs.report('ssf_contribution', { runId: calculatedRun.runId })),
    );
    expect(statusOf(unlocked)).toBe(409);
    expect(errorOf(unlocked).code).toBe('payroll_run_not_locked');
    const forbidden = await rejectOf(
      f.asUser('conf1', () => f.outputs.report('ssf_contribution', { runId: mainRun.runId })),
    );
    expect(statusOf(forbidden)).toBe(403);
    expect(errorOf(forbidden).code).toBe('forbidden');
  });

  it('P2b a caller without payroll.report.read is refused at the controller', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PayrollOutputsController],
      providers: [{ provide: PayrollOutputsService, useValue: f.outputs }],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    let httpUser = f.users.accountant1;
    app.use((_req: unknown, _res: unknown, next: () => void) => {
      const p = httpUser.principal;
      runWithRequestStore(`f32-http-${randomUUID()}`, () => {
        bindIdentity({
          tenantId: p.tenantId,
          organizationId: p.organizationId,
          orgKind: p.orgKind,
          partyId: p.partyId,
          idpOrgId: p.idpOrgId,
          userId: p.zitadelUserId,
          roles: p.roles,
          departmentId: p.departmentId,
          tokenExp: Math.floor(Date.now() / 1000) + 300,
        });
        bindPrincipal(p);
        next();
      });
    });
    const reflector = app.get(Reflector);
    class TestGuard implements CanActivate {
      canActivate(context: ExecutionContext): boolean {
        const action = reflector.getAllAndOverride<string | undefined>(CAN_KEY, [
          context.getHandler(),
          context.getClass(),
        ]);
        const p = currentPrincipal();
        if (action === undefined) return true;
        if (p === undefined || !can(p, action as never).allowed) {
          throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden' });
        }
        return true;
      }
    }
    app.useGlobalGuards(new TestGuard());
    app.useGlobalFilters(new ErrorBodyFilter());
    await app.init();
    try {
      httpUser = f.users.accountant1;
      const res = await request(app.getHttpServer() as Server)
        .get(`/v1/payroll/reports/ssf_contribution?runId=${mainRun.runId}`)
        .expect(403);
      expect((res.body as { error?: { code?: string } }).error?.code).toBe('forbidden');
    } finally {
      await app.close();
    }
  });

  it('P3 a foreign tenant gets no report of this run', async () => {
    const tenantB = await createTenantWithEntity(f.appPool);
    const { userId } = await createStaffUser(f.appPool, {
      ...tenantB,
      roleKeys: ['founder'],
    });
    const principalB: Principal = {
      userId,
      zitadelUserId: `f32-b-${userId}`,
      tenantId: tenantB.tenantId,
      organizationId: tenantB.organizationId,
      orgKind: 'staff' as const,
      partyId: null,
      idpOrgId: tenantB.idpOrgId,
      roles: ['founder'],
      departmentId: null,
      level: 'staff' as const,
      status: 'active' as const,
      grants: new Map([['payroll.report.read', 'all' as const]]),
    };
    const foreign = await runWithRequestStore(`f32-b-${randomUUID()}`, () => {
      bindIdentity({
        tenantId: principalB.tenantId,
        organizationId: principalB.organizationId,
        orgKind: principalB.orgKind,
        partyId: principalB.partyId,
        idpOrgId: principalB.idpOrgId,
        userId: principalB.zitadelUserId,
        roles: principalB.roles,
        departmentId: principalB.departmentId,
        tokenExp: Math.floor(Date.now() / 1000) + 300,
      });
      bindPrincipal(principalB);
      return rejectOf(f.outputs.report('ssf_contribution', { runId: mainRun.runId }));
    });
    expect(statusOf(foreign)).toBe(404);
    expect(errorOf(foreign).code).toBe('not_found');
  });
});
