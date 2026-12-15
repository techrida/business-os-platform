import { randomUUID } from 'node:crypto';

import { DEFAULT_ROLE_PERMISSIONS, type Permission, type Scope } from '@bos/contracts';
import {
  fiscalPeriods,
  fiscalYears,
  fxRates,
  fxRevaluationRuns,
  openItemAllocations,
  openItems,
  postingEvents,
} from '@bos/db';
import { reverseAllocationNpr, type AllocationConsumption } from '../gl/loaders/allocation-npr.js';
import { systemActor, withTx } from '../../platform/db/tx';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { AuditService } from '../../platform/audit/audit.service';
import type { FxCaller } from './fx.caller';
import { FxRevaluationsService } from './fx-revaluations.service';
import { createLoaderHarness, type LoaderHarness, type World } from '../gl/loaders/test/harness';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 240_000 });

const AS_OF = '2026-08-16';
const period = { startDate: '2026-07-17', endDate: AS_OF } as const;
const nextPeriod = { startDate: '2026-08-17', endDate: '2026-09-16' } as const;

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

async function setup() {
  const world = await h.newWorld();
  await h.seedBooks(world, { state: 'trial' });
  const fiscalPeriodId = await withTx(h.db, world.scope, systemActor('fx-test'), async (tx) => {
    const [year] = await tx
      .insert(fiscalYears)
      .values({
        ...world.scope,
        label: '2083/84',
        startDate: period.startDate,
        endDate: nextPeriod.endDate,
      })
      .returning({ id: fiscalYears.id });
    if (!year) throw new Error('fiscal year insert returned no row');
    const rows = await tx
      .insert(fiscalPeriods)
      .values([
        {
          ...world.scope,
          fiscalYearId: year.id,
          periodNo: 1,
          bsYear: 2083,
          bsMonth: 1,
          name: 'P1',
          startDate: period.startDate,
          endDate: period.endDate,
        },
        {
          ...world.scope,
          fiscalYearId: year.id,
          periodNo: 2,
          bsYear: 2083,
          bsMonth: 2,
          name: 'P2',
          startDate: nextPeriod.startDate,
          endDate: nextPeriod.endDate,
        },
      ])
      .returning({ id: fiscalPeriods.id, periodNo: fiscalPeriods.periodNo });
    const first = rows.find((row) => row.periodNo === 1);
    if (!first) throw new Error('period P1 insert returned no row');
    await tx.insert(fxRates).values({
      tenantId: world.scope.tenantId,
      currency: 'USD',
      rateNpr: '132.25',
      source: 'manual',
      rateDate: AS_OF,
      enteredBy: world.user.id,
    });
    return first.id;
  });

  const grants = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.finance)) as Map<
    Permission,
    Scope
  >;
  const principal: Principal = {
    userId: world.user.id,
    zitadelUserId: `fx-test-${world.user.id}`,
    ...world.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: world.idpOrgId,
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants,
  };
  const caller: FxCaller = {
    current: () => ({ scope: world.scope, actor: world.user, principal }),
  };
  const service = new FxRevaluationsService(
    h.db,
    caller,
    new AuditService(h.db),
    {} as never,
    h.ledger,
    h.poster,
  );
  const invoice = await h.issueInvoice(world, {
    currency: 'USD',
    rate: '133',
    issueDate: '2026-08-01',
    lines: [{ supplyKind: 'service', taxable: '1000.00', vat: '0.00' }],
  });
  return { world, fiscalPeriodId, service, invoice };
}

async function createRun(fixture: Awaited<ReturnType<typeof setup>>) {
  return fixture.service.create({ fiscalPeriodId: fixture.fiscalPeriodId }, randomUUID());
}

async function payment(world: World, amount: string, date: string) {
  return h.verifyPayment(world, { currency: 'USD', rate: '134', receivedOn: date, amount });
}

async function frozenAllocation(
  world: World,
  input: {
    debitItemId: string;
    creditItemId: string;
    amount: string;
    date: string;
    consumption: AllocationConsumption;
    reversesAllocationId?: string;
  },
) {
  return withTx(h.db, world.scope, world.user, async (tx) => {
    const reversesAllocationId = input.reversesAllocationId ?? null;
    const [allocation] = await tx
      .insert(openItemAllocations)
      .values({
        ...world.scope,
        debitItemId: input.debitItemId,
        creditItemId: input.creditItemId,
        amount: input.amount,
        reversesAllocationId,
        ...(reversesAllocationId === null ? {} : { reason: 'Verified parent reversal' }),
        createdBy: world.user.id,
        createdAt: new Date(`${input.date}T06:00:00.000Z`),
      })
      .returning();
    if (!allocation) throw new Error('allocation insert returned no row');
    const event = await h.ledger.recordEvent(tx, world.scope, world.user, {
      sourceType: 'allocation',
      sourceId: allocation.id,
      event: reversesAllocationId === null ? 'allocation' : 'allocation_reversed',
      accountingDate: input.date,
      payload: {
        ...(reversesAllocationId === null ? {} : { reversesAllocationId }),
        debitItemId: allocation.debitItemId,
        creditItemId: allocation.creditItemId,
        amount: allocation.amount,
        currency: 'USD',
        consumption: input.consumption,
      },
    });
    return { id: allocation.id, eventId: event.event.id };
  });
}

async function missingEventAllocation(
  world: World,
  input: { debitItemId: string; creditItemId: string; amount: string; date: string },
) {
  return withTx(h.db, world.scope, world.user, async (tx) => {
    const [allocation] = await tx
      .insert(openItemAllocations)
      .values({
        ...world.scope,
        debitItemId: input.debitItemId,
        creditItemId: input.creditItemId,
        amount: input.amount,
        createdBy: world.user.id,
        createdAt: new Date(`${input.date}T06:00:00.000Z`),
      })
      .returning({ id: openItemAllocations.id });
    if (!allocation) throw new Error('allocation insert returned no row');
    return allocation.id;
  });
}

describe('F22 allocation history in a period-end revaluation', () => {
  it('uses the frozen per-item NPR take while allocation amounts set the open foreign balance', async () => {
    const fixture = await setup();
    const { world, invoice } = fixture;
    const paid = await payment(world, '400.00', '2026-08-10');
    await frozenAllocation(world, {
      debitItemId: invoice.openItemId,
      creditItemId: paid.openItemId,
      amount: '400.00',
      date: '2026-08-10',
      consumption: { v: 1, debitNpr: '53200.00', creditNpr: '53600.00' },
    });

    const run = await createRun(fixture);

    expect(run.lines).toHaveLength(1);
    expect(run.lines[0]).toMatchObject({
      openItemId: invoice.openItemId,
      openAmount: '600',
      carryingNpr: '79800',
      revaluedNpr: '79350',
      differenceNpr: '-450',
    });
  });

  it('posts the revaluation on the cutoff and creates its exact next-period reversal', async () => {
    const fixture = await setup();
    const { world, invoice, service } = fixture;
    const closePeriod = { id: fixture.fiscalPeriodId, ...period };
    const before = await withTx(h.db, world.scope, world.user, (tx) =>
      service.closeCheck(tx, world.scope, closePeriod),
    );
    expect(before).toMatchObject({
      ok: false,
      blockers: 1,
      link: '/accounting/revaluation',
    });

    const run = await createRun(fixture);

    await withTx(h.db, world.scope, world.user, (tx) =>
      tx
        .update(fxRevaluationRuns)
        .set({ status: 'pending_approval' })
        .where(eq(fxRevaluationRuns.id, run.id)),
    );
    await withTx(h.db, world.scope, world.user, (tx) => service.decide(tx, run.id, 'approved'));

    const events = await withTx(h.db, world.scope, world.user, (tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          and(
            eq(postingEvents.tenantId, world.scope.tenantId),
            eq(postingEvents.organizationId, world.scope.organizationId),
            eq(postingEvents.sourceType, 'fx_revaluation_run'),
            eq(postingEvents.sourceId, run.id),
          ),
        ),
    );
    const posted = events.find((event) => event.event === 'finance.fx_revaluation.posted');
    const reversed = events.find((event) => event.event === 'finance.fx_revaluation.reversed');
    expect(posted?.accountingDate).toBe(AS_OF);
    expect(posted?.payload).toMatchObject({
      currency: 'NPR',
      components: [
        {
          key: 'ar_loss',
          amount: '750.00',
          amountNpr: '750.00',
          dims: { openItemId: invoice.openItemId },
        },
      ],
    });
    expect(reversed?.accountingDate).toBe(nextPeriod.startDate);
    expect(reversed?.reversesEventId).toBe(posted?.id);
    expect(reversed?.payload).toMatchObject({
      eventType: 'finance.fx_revaluation.reversed',
      components: [],
    });
    const [unchangedItem] = await withTx(h.db, world.scope, world.user, (tx) =>
      tx.select().from(openItems).where(eq(openItems.id, invoice.openItemId)),
    );
    expect(unchangedItem).toMatchObject({
      amount: '1000.00',
      amountNpr: '133000.00',
      fxRate: '133.000000',
    });
    const detail = await service.detail(run.id);
    expect(detail.status).toBe('reversed');
    expect(detail.postedAt).toBeTruthy();
    expect(detail.reversedAt).toBeTruthy();
    const after = await withTx(h.db, world.scope, world.user, (tx) =>
      service.closeCheck(tx, world.scope, closePeriod),
    );
    expect(after).toMatchObject({ ok: true, detail: 'Revaluation posted' });
  });

  it('restores the parent per-side frozen take for an exact verified reversal', async () => {
    const fixture = await setup();
    const { world, invoice } = fixture;
    const paid = await payment(world, '250.00', '2026-08-10');
    const parentConsumption: AllocationConsumption = {
      v: 1,
      debitNpr: '33250.00',
      creditNpr: '33500.00',
    };
    const parent = await frozenAllocation(world, {
      debitItemId: invoice.openItemId,
      creditItemId: paid.openItemId,
      amount: '250.00',
      date: '2026-08-10',
      consumption: parentConsumption,
    });
    await frozenAllocation(world, {
      debitItemId: invoice.openItemId,
      creditItemId: paid.openItemId,
      amount: '-250.00',
      date: '2026-08-12',
      reversesAllocationId: parent.id,
      consumption: reverseAllocationNpr(parentConsumption),
    });

    const run = await createRun(fixture);

    expect(run.lines).toHaveLength(1);
    expect(run.lines[0]).toMatchObject({
      openItemId: invoice.openItemId,
      openAmount: '1000',
      carryingNpr: '133000',
    });
  });

  it('excludes 1,001 post-cutoff rows before enforcing the history safety cap', async () => {
    const fixture = await setup();
    const { world, invoice } = fixture;
    await withTx(h.db, world.scope, world.user, async (tx) => {
      const credits = Array.from({ length: 1_001 }, () => ({
        id: randomUUID(),
        ...world.scope,
        side: 'receivable' as const,
        direction: 'credit' as const,
        customerPartyId: world.customerId,
        vendorPartyId: null,
        sourceType: 'payment' as const,
        sourceId: randomUUID(),
        currency: 'USD' as const,
        amount: '0.01',
        amountNpr: '1.33',
        fxRate: '133.000000',
        fxSource: 'manual',
        fxDate: '2026-08-20',
        documentDate: '2026-08-20',
      }));
      await tx.insert(openItems).values(credits);
      await tx.insert(openItemAllocations).values(
        credits.map((credit) => ({
          ...world.scope,
          debitItemId: invoice.openItemId,
          creditItemId: credit.id,
          amount: '0.01',
          createdBy: world.user.id,
          createdAt: new Date('2026-08-20T06:00:00.000Z'),
        })),
      );
    });

    const run = await createRun(fixture);

    expect(run.lines).toHaveLength(1);
    expect(run.lines[0]).toMatchObject({ openAmount: '1000', carryingNpr: '133000' });
  });

  it('refuses a related pre-cutoff allocation whose take has no verifiable posting event', async () => {
    const fixture = await setup();
    const { world, invoice } = fixture;
    const paid = await payment(world, '400.00', '2026-08-10');
    const allocationId = await missingEventAllocation(world, {
      debitItemId: invoice.openItemId,
      creditItemId: paid.openItemId,
      amount: '400.00',
      date: '2026-08-10',
    });

    await expect(createRun(fixture)).rejects.toThrow(
      `Allocation history for item ${invoice.openItemId} has no matching posting event`,
    );
    expect(allocationId).toBeTruthy();
  });
});
