import { randomUUID } from 'node:crypto';

import type { PostingEventV2, RoleKey, TravelAdvanceInput } from '@bos/contracts';
import { expensePaymentHandoffs, scoped, travelAdvances } from '@bos/db';
import { and, eq } from 'drizzle-orm';
import { sql } from 'drizzle-orm';

import {
  asSecondPerson,
  SKIP_LIVE_PUBLISHER_CHECK,
} from '../../../../../test/support/second-person';
import { ApprovalsAdminService } from '../../../approvals/admin.service';
import {
  TRAVEL_ADVANCE_DOCUMENT_TYPE,
  TRAVEL_ADVANCE_WORKFLOW_SPEC,
} from '../../../access-settings/access-catalogue';
import { withTx } from '../../../../platform/db/tx';
import { SettingsService } from '../../../../platform/settings/settings.service';
import type { LedgerService } from '../../../ledger/ledger.service';
import { setUp as setUpExpenseHarness } from '../../test/approval-harness';
import type { ExpenseApprovalHarness } from '../../test/approval-harness';
import { AdvancesService } from '../travel-advances.service';
import { TravelAdvanceSubject } from '../travel-advance.subject';

export interface TravelAdvanceHarness extends ExpenseApprovalHarness {
  advances: AdvancesService;
  ledgerEvents: PostingEventV2[];
  now(): Date;
  setNow(date: Date): void;
  approveAll(advanceId: string): Promise<void>;
  pickHandoff(handoffId: string): Promise<void>;
  setSettlementDays(days: number | null): Promise<void>;
  setWriteOffEnabled(enabled: boolean): Promise<void>;
  payOut(handoffId: string): Promise<void>;
  recordPayrollRecovery(
    advanceId: string,
    amountNpr: string,
    entryDate: string,
    payrollInputLineId?: string,
  ): Promise<void>;
  advanceRow(id: string): Promise<typeof travelAdvances.$inferSelect>;
  handoffsForAdvance(id: string): Promise<(typeof expensePaymentHandoffs.$inferSelect)[]>;
  disbursedAdvance(
    amount: string,
    userId?: string,
    tripEnd?: string,
  ): Promise<Awaited<ReturnType<AdvancesService['create']>>>;
}

export async function setUp(
  drizzleDb: Parameters<typeof setUpExpenseHarness>[0],
): Promise<TravelAdvanceHarness> {
  let currentTime = new Date('2026-12-07T06:00:00Z');
  const ledgerEvents: PostingEventV2[] = [];
  const ledger = {
    recordPosting: (_tx: unknown, _scope: unknown, _actor: unknown, event: PostingEventV2) => {
      ledgerEvents.push(event);
      return Promise.resolve({
        event: {} as never,
        created: true,
        accountingDate: event.accountingDate,
      });
    },
  } as unknown as LedgerService;

  const base = await setUpExpenseHarness(drizzleDb, {
    ledger,
    captureNotifications: true,
    createAdvances: ({
      db,
      caller,
      employees,
      reporting,
      settings,
      money,
      numbering,
      approvals,
      audit,
      ledger: serviceLedger,
    }) =>
      new AdvancesService(
        db,
        caller,
        employees,
        reporting,
        settings,
        money,
        numbering,
        approvals,
        audit,
        serviceLedger,
        () => new Date(currentTime),
      ),
  });
  const advances = base.advances;
  if (advances === undefined) throw new Error('Expected the travel advance service.');

  const admin = new ApprovalsAdminService(base.db, base.audit, base.caller, () => currentTime);
  const publisher = new ApprovalsAdminService(
    base.db,
    base.audit,
    asSecondPerson(base.caller),
    () => currentTime,
  );
  await base.requestAs(base.U.founder, 'founder', () =>
    admin.createWorkflow({
      key: TRAVEL_ADVANCE_DOCUMENT_TYPE,
      name: 'Travel advance',
      spec: TRAVEL_ADVANCE_WORKFLOW_SPEC,
    }),
  );
  await base.requestAs(base.U.founder, 'founder', () =>
    publisher.publish(TRAVEL_ADVANCE_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK),
  );
  base.approvals.registerSubject(new TravelAdvanceSubject(advances));

  const settings = new SettingsService(base.db);
  await base.requestAs(base.U.founder, 'founder', async () => {
    const { scope, actor } = base.caller.current();
    await withTx(base.db, scope, actor, (tx) =>
      settings.set(tx, 'expense.advance.settlement_days', 30),
    );
  });
  await base.read((tx) =>
    tx.execute(sql`INSERT INTO app.fx_rates (tenant_id, currency, rate_npr, source, rate_date)
      VALUES (${base.scope.tenantId}, 'USD', '132.450000', 'test', '2026-12-01')`),
  );

  const result: TravelAdvanceHarness = {
    ...base,
    advances,
    ledgerEvents,
    now: () => new Date(currentTime),
    setNow: (date) => {
      currentTime = new Date(date);
    },
    setSettlementDays: (days) =>
      base.requestAs(base.U.founder, 'founder', async () => {
        const { scope, actor } = base.caller.current();
        await withTx(base.db, scope, actor, (tx) =>
          settings.set(tx, 'expense.advance.settlement_days', days),
        );
      }),
    setWriteOffEnabled: (enabled) =>
      base.requestAs(base.U.founder, 'founder', async () => {
        const { scope, actor } = base.caller.current();
        await withTx(base.db, scope, actor, (tx) =>
          settings.set(tx, 'expense.advance.write_off_enabled', enabled),
        );
      }),
    approveAll: async (advanceId) => {
      const [request] = await base.read((tx) =>
        tx
          .select({ id: travelAdvances.approvalRequestId })
          .from(travelAdvances)
          .where(scoped(base.scope).where(travelAdvances, eq(travelAdvances.id, advanceId))),
      );
      if (request?.id === null || request === undefined)
        throw new Error('The travel advance has no approval request.');
      await base.decideAll(request.id);
    },
    pickHandoff: async (handoffId) =>
      base.requestAs(base.U.finance, 'finance', async () => {
        const { scope, actor } = base.caller.current();
        await withTx(base.db, scope, actor, (tx) =>
          base.payout.markPicked(tx, scope, handoffId, randomUUID()),
        );
      }),
    payOut: async (handoffId) =>
      base.requestAs(base.U.finance, 'finance', async () => {
        const { scope, actor } = base.caller.current();
        await withTx(base.db, scope, actor, async (tx) => {
          const handoff = await base.payout.getHandoff(tx, scope, handoffId);
          if (handoff.status === 'open')
            await base.payout.markPicked(tx, scope, handoffId, randomUUID());
          await base.payout.markDone(tx, scope, handoffId, {
            reference: 'E2E',
            doneAt: new Date(currentTime),
          });
        });
      }),
    recordPayrollRecovery: async (
      advanceId,
      amountNpr,
      entryDate,
      payrollInputLineId = randomUUID(),
    ) =>
      base.requestAs(base.U.finance, 'finance', async () => {
        const { scope, actor } = base.caller.current();
        await withTx(base.db, scope, actor, (tx) =>
          advances.recordPayrollRecovery(tx, scope, {
            advanceId,
            payrollInputLineId,
            amountNpr,
            entryDate,
          }),
        );
      }),
    advanceRow: async (id) => {
      const [row] = await base.read((tx) =>
        tx
          .select()
          .from(travelAdvances)
          .where(scoped(base.scope).where(travelAdvances, eq(travelAdvances.id, id))),
      );
      if (row === undefined) throw new Error(`No travel advance ${id}.`);
      return row;
    },
    handoffsForAdvance: (id) =>
      base.read((tx) =>
        tx
          .select()
          .from(expensePaymentHandoffs)
          .where(
            scoped(base.scope).where(
              expensePaymentHandoffs,
              and(
                eq(expensePaymentHandoffs.sourceType, 'travel_advance'),
                eq(expensePaymentHandoffs.sourceId, id),
              ),
            ),
          ),
      ),
    disbursedAdvance: async (amount, userId = base.U.employee, tripEnd = '2026-12-16') => {
      const role = base.roleOf(userId);
      const draft = await base.requestAs(userId, role, () =>
        advances.create({
          purpose: 'Client visit',
          destination: 'Pokhara',
          tripStart: '2026-12-14',
          tripEnd,
          currency: 'NPR',
          amount,
          costCenterId: base.costCenterId,
        }),
      );
      const submitted = await base.requestAs(userId, role, () =>
        advances.submit(draft.id, { expectedVersion: draft.version }, randomUUID()),
      );
      await result.approveAll(submitted.id);
      const handoffs = await result.handoffsForAdvance(submitted.id);
      const payout = handoffs.find((handoff) => handoff.kind === 'advance_disbursement');
      if (payout === undefined) throw new Error('The advance has no disbursement handoff.');
      await result.payOut(payout.id);
      return base.requestAs(base.U.finance, 'finance', () => advances.get(submitted.id));
    },
  };
  return result;
}

export async function createAdvance(
  harness: TravelAdvanceHarness,
  input: TravelAdvanceInput,
  userId = harness.U.employee,
  role: RoleKey = harness.roleOf(userId),
) {
  return harness.requestAs(userId, role, () => harness.advances.create(input));
}
