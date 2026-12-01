// Integration tests of the rate cards (D-P5-07) and the workday setting (D-P5-03) on a real Postgres. Setup in
// test/harness.ts. Run: pnpm --filter @bos/api exec vitest run src/modules/timesheets/cost-rates.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  rateInForce,
  type AccessScope,
  type Permission,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { HttpException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { CostRatesService } from './cost-rates.service';
import { NOW, bodyOf, httpErrorOf, rateFor, setUp, type Harness } from './test/harness';
import type { TimesheetsCaller } from './timesheets.caller';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const connect = (url: string) => {
  const pool = new Pool({ connectionString: url, max: 8 });
  return { pool, db: drizzle({ client: pool }), end: () => pool.end() };
};

let h: Harness;

beforeAll(async () => {
  h = await setUp(connect);
});

afterAll(async () => {
  await h?.done();
});

describe('cost rate access (D-P5-07)', () => {
  it('refuses an employee, a Project Manager and an Operations Head: 403, nothing read', async () => {
    await rateFor(h, h.U.emp, '2026-01-01', '500');
    for (const [user, role] of [
      [h.U.emp, 'operations_officer'],
      [h.U.pm, 'pmo'],
      [h.U.ops, 'operations_head'],
    ] as const) {
      h.as(user, role);
      expect((await httpErrorOf(h.rates.list(h.U.emp))).getStatus()).toBe(403);
      const create = h.rates.create(
        { userId: user, effectiveFrom: '2026-02-01', currency: 'NPR', hourlyRate: '1' },
        randomUUID(),
      );
      expect((await httpErrorOf(create)).getStatus()).toBe(403);
    }
  });

  it('lets Finance and Management read the card, billable rates included', async () => {
    await rateFor(h, h.U.emp2, '2026-01-01', '450.5', '1200');
    for (const [user, role] of [
      [h.U.fin, 'finance'],
      [h.U.mgmt, 'management'],
    ] as const) {
      h.as(user, role);
      expect(await h.rates.list(h.U.emp2)).toEqual([
        expect.objectContaining({
          effectiveFrom: '2026-01-01',
          effectiveTo: null,
          hourlyRate: '450.500000',
          billableHourlyRate: '1200.000000',
          billableDailyRate: null,
        }),
      ]);
    }
  });
});

describe('rate card overlaps', () => {
  it('ends the open earlier row the day before a new one, in the same transaction', async () => {
    const userId = h.U.head;
    const first = await rateFor(h, userId, '2026-01-01', '500');
    const second = await rateFor(h, userId, '2026-07-01', '600');
    const card = await h.rates.list(userId);
    expect(card.map((r) => [r.effectiveFrom, r.effectiveTo, r.hourlyRate])).toEqual([
      ['2026-01-01', '2026-06-30', '500.000000'],
      ['2026-07-01', null, '600.000000'],
    ]);
    expect(card[0]!.id).toBe(first.id);
    expect(card[0]!.version).toBe(2);
    expect(rateInForce(card, '2026-06-30')?.id).toBe(first.id);
    expect(rateInForce(card, '2026-07-01')?.id).toBe(second.id);
  });

  it('refuses a second row from the same date, an earlier date and a date inside an ended row: 409', async () => {
    const userId = h.U.pm;
    const first = await rateFor(h, userId, '2026-03-01', '500');
    expect(bodyOf(await httpErrorOf(rateFor(h, userId, '2026-03-01', '550')))).toMatchObject({
      code: 'conflict',
    });
    expect((await httpErrorOf(rateFor(h, userId, '2026-02-01', '550'))).getStatus()).toBe(409);

    h.as(h.U.fin, 'finance');
    const ended = await h.rates.end(first.id, first.version, 'Left the project team', randomUUID());
    expect(ended.effectiveTo).toBe('2026-11-09');
    // Inside the ended window: 409, and the card is unchanged.
    expect((await httpErrorOf(rateFor(h, userId, '2026-06-01', '550'))).getStatus()).toBe(409);
    expect(await h.rates.list(userId)).toEqual([ended]);
    // After it ended: fine.
    expect((await rateFor(h, userId, '2026-11-10', '550')).effectiveTo).toBeNull();
  });

  it('keeps the card free of overlaps when two creates for one person race', async () => {
    // withTx takes the tenant lock first, so the two run one after the other in either order. 05-01 first: 06-01
    // then ends it, and both succeed. 06-01 first: 05-01 is earlier than the latest row, a 409. Nothing else.
    const userId = h.U.ops;
    const [may, june] = await Promise.allSettled([
      rateFor(h, userId, '2026-05-01', '500'),
      rateFor(h, userId, '2026-06-01', '510'),
    ]);
    expect(june.status).toBe('fulfilled');
    h.as(h.U.fin, 'finance');
    const card = (await h.rates.list(userId)).map((r) => [r.effectiveFrom, r.effectiveTo]);
    if (may.status === 'fulfilled') {
      expect(card).toEqual([
        ['2026-05-01', '2026-05-31'],
        ['2026-06-01', null],
      ]);
    } else {
      const reason: unknown = may.reason;
      expect(reason).toBeInstanceOf(HttpException);
      expect((reason as HttpException).getStatus()).toBe(409);
      expect(bodyOf(reason as HttpException).message).toContain('starting after that date');
      expect(card).toEqual([['2026-06-01', null]]);
    }
  });

  it('refuses to end a row that has not started, or has already ended: 409', async () => {
    const userId = h.U.mgmt;
    const future = await rateFor(h, userId, '2026-12-01', '700');
    h.as(h.U.fin, 'finance');
    const notStarted = await httpErrorOf(
      h.rates.end(future.id, future.version, 'Mistake', randomUUID()),
    );
    expect(notStarted.getStatus()).toBe(409);
    expect((await httpErrorOf(h.rates.end(future.id, 99, 'Stale', randomUUID()))).getStatus()).toBe(
      409,
    );
  });
});

describe('rate values (D-P5-07)', () => {
  it('refuses a zero day rate with 400 and leaves the open row as it was', async () => {
    const userId = await h.newStaff('operations_officer');
    const open = await rateFor(h, userId, '2026-01-01', '500');
    h.as(h.U.fin, 'finance');
    const error = await httpErrorOf(
      h.rates.create(
        { userId, effectiveFrom: '2026-07-01', currency: 'NPR', hourlyRate: '600', dailyRate: '0' },
        randomUUID(),
      ),
    );
    expect(error.getStatus()).toBe(400);
    expect(bodyOf(error).code).toBe('bad_request');
    expect(await h.rates.list(userId)).toEqual([open]);
  });

  it('refuses a negative billable rate with 400', async () => {
    const userId = await h.newStaff('operations_officer');
    h.as(h.U.fin, 'finance');
    const error = await httpErrorOf(
      h.rates.create(
        {
          userId,
          effectiveFrom: '2026-01-01',
          currency: 'NPR',
          hourlyRate: '600',
          billableHourlyRate: '-1',
        },
        randomUUID(),
      ),
    );
    expect(error.getStatus()).toBe(400);
    expect(await h.rates.list(userId)).toEqual([]);
  });
});

describe('workday setting (D-P5-03)', () => {
  it('reads 8.00 without a row, upserts, and checks expectedVersion', async () => {
    h.as(h.U.emp, 'operations_officer');
    expect(await h.rates.getWorkday()).toEqual({ workdayHours: '8.00', version: 0 });
    expect(
      (await httpErrorOf(h.rates.updateWorkday({ workdayHours: '7.5' }, randomUUID()))).getStatus(),
    ).toBe(403);

    h.as(h.U.fin, 'finance');
    expect(await h.rates.updateWorkday({ workdayHours: '7.5' }, randomUUID())).toEqual({
      workdayHours: '7.50',
      version: 1,
    });
    const stale = h.rates.updateWorkday({ workdayHours: '9', expectedVersion: 5 }, randomUUID());
    expect((await httpErrorOf(stale)).getStatus()).toBe(409);
    // Version 0 means "only if nobody has saved it yet", and a row exists now.
    const zero = h.rates.updateWorkday({ workdayHours: '9', expectedVersion: 0 }, randomUUID());
    expect((await httpErrorOf(zero)).getStatus()).toBe(409);
    expect(
      await h.rates.updateWorkday({ workdayHours: '8', expectedVersion: 1 }, randomUUID()),
    ).toEqual({ workdayHours: '8.00', version: 2 });
  });

  it('lets one of two admins saving from version 0 win; the other gets 409', async () => {
    // A fresh entity: the shared one may already have a settings row.
    const tenant = await createTenantWithEntity(h.appPool);
    const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
    const admin = async () =>
      (
        await createStaffUser(h.appPool, {
          ...scope,
          idpOrgId: tenant.idpOrgId,
          roleKeys: ['finance'],
        })
      ).userId;
    const serviceAs = (userId: string) => {
      const principal: Principal = {
        userId,
        zitadelUserId: `z-${userId}`,
        ...scope,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: 'unused',
        roles: ['finance'],
        departmentId: null,
        level: 'staff',
        status: 'active',
        grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.finance)) as Map<
          Permission,
          AccessScope
        >,
      };
      const caller = {
        current: () => ({
          scope,
          actor: { kind: 'user' as const, id: userId, correlationId: 'test-corr' },
          principal,
        }),
      } as unknown as TimesheetsCaller;
      return new CostRatesService(h.db, new AuditService(h.db), caller, () => NOW);
    };
    const [a, b] = [serviceAs(await admin()), serviceAs(await admin())];
    expect(await a.getWorkday()).toEqual({ workdayHours: '8.00', version: 0 });

    const results = await Promise.allSettled([
      a.updateWorkday({ workdayHours: '7', expectedVersion: 0 }, randomUUID()),
      b.updateWorkday({ workdayHours: '9', expectedVersion: 0 }, randomUUID()),
    ]);
    const won = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const lost = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toBeInstanceOf(HttpException);
    expect((lost[0] as HttpException).getStatus()).toBe(409);
    expect(won[0]!.version).toBe(1);
    expect(await a.getWorkday()).toEqual(won[0]);
  });
});
