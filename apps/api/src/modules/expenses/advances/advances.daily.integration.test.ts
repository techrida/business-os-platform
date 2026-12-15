import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { notifications, outbox } from '@bos/db';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AdvancesDailySteps } from './advances.daily';
import { setUp, type TravelAdvanceHarness } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: TravelAdvanceHarness;

beforeAll(async () => {
  h = await setUp((options) => drizzle(options));
});

afterAll(async () => {
  await h?.done();
});

describe('travel advance daily notifications', () => {
  it('W16 sends due and overdue notices on the documented schedule', async () => {
    const advance = await h.disbursedAdvance('5000.00');
    const daily = new AdvancesDailySteps(h.notify as never, h.reporting);
    const run = (step: ReturnType<AdvancesDailySteps['settlementDue']>, day: string) =>
      h.read((tx) => step.run(tx, h.scope, day));
    const settlementStep = daily.settlementDue();
    const overdueStep = daily.overdue();

    expect(await run(settlementStep, '2027-01-11')).toBe(0);
    expect(await run(settlementStep, '2027-01-12')).toBe(1);
    expect(await run(settlementStep, '2027-01-12')).toBe(1);
    const settlementNotices = await h.read((tx) =>
      tx
        .select()
        .from(notifications)
        .where(eq(notifications.dedupeKey, `people.advance.settlement_due:${advance.id}`)),
    );
    const settlementEmails = await h.read((tx) =>
      tx
        .select()
        .from(outbox)
        .where(eq(outbox.dedupeKey, `people.advance.settlement_due:${advance.id}:${h.U.employee}`)),
    );
    expect(settlementNotices).toMatchObject([
      {
        userId: h.U.employee,
        title: 'Settle your travel advance',
        link: `/expenses/advances/${advance.id}`,
      },
    ]);
    expect(settlementEmails).toMatchObject([{ template: 'people.advance.settlement_due' }]);

    expect(await run(overdueStep, '2027-01-16')).toBe(1);
    expect(await run(overdueStep, '2027-01-17')).toBe(0);
    expect(await run(overdueStep, '2027-01-23')).toBe(1);
    const recipients = await h.read((tx) =>
      tx
        .select({ userId: notifications.userId, dedupeKey: notifications.dedupeKey })
        .from(notifications)
        .where(
          and(
            eq(notifications.organizationId, h.scope.organizationId),
            eq(notifications.link, `/expenses/advances/${advance.id}`),
          ),
        ),
    );
    expect(recipients).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: h.U.employee,
          dedupeKey: `people.advance.overdue:${advance.id}:2027-01-16:employee`,
        }),
        expect.objectContaining({
          userId: h.U.manager,
          dedupeKey: `people.advance.overdue:${advance.id}:2027-01-16:manager`,
        }),
        expect.objectContaining({
          userId: h.U.finance,
          dedupeKey: `people.advance.overdue:${advance.id}:2027-01-16:finance`,
        }),
      ]),
    );

    const lineId = randomUUID();
    await h.recordPayrollRecovery(advance.id, '5000.00', '2027-01-30', lineId);
    expect(await run(overdueStep, '2027-01-30')).toBe(0);
    expect(
      await h.read((tx) =>
        tx
          .select()
          .from(notifications)
          .where(
            eq(notifications.dedupeKey, `people.advance.overdue:${advance.id}:2027-01-30:employee`),
          ),
      ),
    ).toHaveLength(0);
  });
});
