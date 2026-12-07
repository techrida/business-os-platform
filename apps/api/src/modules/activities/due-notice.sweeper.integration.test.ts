// Integration test of the follow-up due job (C31) on a real Postgres: one bell notice per follow-up on its due day
// in Asia/Kathmandu, for planned follow-ups with an assignee only, in every entity of the tenant.
// Run: pnpm --filter @bos/api exec vitest run src/modules/activities/due-notice.sweeper.integration.test.ts
import 'reflect-metadata';

import { activities } from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TenantRunner } from '../../platform/db/tenant-run';
import { systemActor, withTx } from '../../platform/db/tx';
import { startHarness, type EntityScope, type Harness } from '../leads/test/harness';
import { FollowUpDueSweeper } from './due-notice.sweeper';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
});

afterAll(async () => {
  await h?.stop();
});

describe('follow-up due notice (C31)', () => {
  it('sends one due notice per follow-up on its due day', async () => {
    const user = await h.member({ roles: ['sales'] });
    const customer = await h.seedCustomer();
    const plant = async (
      scope: EntityScope,
      subject: string,
      dueAt: string,
      over: { assigneeUserId?: string | null; completedAt?: Date } = {},
    ): Promise<string> => {
      const [row] = await withTx(h.db, scope, systemActor('test'), (tx) =>
        tx
          .insert(activities)
          .values({
            ...scope,
            kind: 'call',
            subject,
            customerId: customer,
            dueAt: new Date(dueAt),
            assigneeUserId: user,
            ...over,
          })
          .returning({ id: activities.id }),
      );
      return row!.id;
    };
    const dueA = await plant(h.scopeA, 'Call A', '2026-12-05T06:00:00Z');
    const dueB = await plant(h.scopeA, 'Call B', '2026-12-06T06:00:00Z');
    await plant(h.scopeA, 'Call C', '2026-12-05T07:00:00Z', {
      completedAt: new Date('2026-12-05T03:00:00Z'),
    });
    await plant(h.scopeA, 'Call D', '2026-12-05T08:00:00Z', { assigneeUserId: null });
    const dueE = await plant(h.scopeB, 'Call E', '2026-12-05T09:00:00Z');

    const byKey = (x: { dedupe_key: string }, y: { dedupe_key: string }) =>
      x.dedupe_key < y.dedupe_key ? -1 : 1;
    const notices = async () =>
      (
        (
          await h.ownerPool.query(
            `SELECT user_id, title, link, dedupe_key FROM app.notifications
            WHERE tenant_id = $1 AND dedupe_key LIKE 'activity.follow_up_due:%'`,
            [h.scopeA.tenantId],
          )
        ).rows as { user_id: string; title: string; link: string; dedupe_key: string }[]
      ).sort(byKey);
    const expected = (id: string, subject: string, day: string) => ({
      user_id: user,
      title: `Follow-up due today: ${subject}`,
      link: '/activities',
      dedupe_key: `activity.follow_up_due:${id}:${day}`,
    });

    const sweeper = new FollowUpDueSweeper(new TenantRunner(h.db), h.notify);
    // 09:45 in Kathmandu on 2026-12-05.
    await sweeper.sweep(new Date('2026-12-05T04:00:00Z'));
    const first = [expected(dueA, 'Call A', '2026-12-05'), expected(dueE, 'Call E', '2026-12-05')];
    expect(await notices()).toEqual([...first].sort(byKey));

    await sweeper.sweep(new Date('2026-12-05T04:00:00Z'));
    expect(await notices()).toEqual([...first].sort(byKey));

    await sweeper.sweep(new Date('2026-12-06T04:00:00Z'));
    expect(await notices()).toEqual([...first, expected(dueB, 'Call B', '2026-12-06')].sort(byKey));
  });
});
