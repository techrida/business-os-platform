import { attendanceDays } from '@bos/db';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { enqueueAttendanceRecalc } from '../../employees/attendance-recalc';
import { addDays, daysFrom } from '../shifts/shifts.rules';
import { periodLabel } from './periods.rules';
import { createPeriodWorld, type PeriodWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const TODAY = '2026-12-07';
const PAST = '2026-11-02';
const PM = bsMonthOfDay(PAST);
const PR = bsMonthRange(PM.bsYear, PM.bsMonth);
const CUR = '2026-12-01';
const CM = bsMonthOfDay(CUR);

let world: PeriodWorld;

beforeEach(async () => {
  world = await createPeriodWorld(drizzle);
});

afterEach(async () => {
  await world?.close();
});

describe('attendance periods', () => {
  it('W11 periods are made once per BS month and read by day', async () => {
    expect(PR.end < TODAY).toBe(true);
    world.as(world.users.U3);
    const actor = world.caller.current().actor;
    const ref = await withTx(world.db, world.scopeA1, actor, async (tx) => {
      const first = await world.periods.ensurePeriod(tx, world.scopeA1, PM.bsYear, PM.bsMonth);
      const second = await world.periods.ensurePeriod(tx, world.scopeA1, PM.bsYear, PM.bsMonth);
      expect(second.id).toBe(first.id);
      expect(first).toMatchObject({
        periodStart: PR.start,
        periodEnd: PR.end,
        bsYear: PM.bsYear,
        bsMonth: PM.bsMonth,
        status: 'open',
      });
      expect(await world.periods.periodOf(tx, world.scopeA1, PAST)).toEqual(first);
      expect(await world.periods.periodOf(tx, world.scopeA1, '2030-01-01')).toBeNull();
      return first;
    });
    const { rows } = await world.ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.attendance_periods
        WHERE tenant_id = $1 AND organization_id = $2`,
      [world.scopeA1.tenantId, world.scopeA1.organizationId],
    );
    expect(rows[0]?.n).toBe(1);

    await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.attendance_periods
              SET status = 'locked', locked_at = now()
            WHERE id = ${ref.id}`,
      );
    });
    await withTx(world.db, world.scopeA1, actor, async (tx) => {
      expect(await world.periods.isLocked(tx, world.scopeA1, PAST)).toBe(true);
      const locked = await world.periods.lockedDays(
        tx,
        world.scopeA1,
        addDays(PR.start, -2),
        addDays(PR.start, 1),
      );
      expect(locked).toEqual(new Set([PR.start, addDays(PR.start, 1)]));
    });

    const fake = {
      key: 'fake',
      canReopen: () => Promise.resolve({ ok: true as const }),
      onReopened: () => Promise.resolve(undefined),
    };
    world.periods.registerReopenListener(fake);
    expect(() => world.periods.registerReopenListener(fake)).toThrow('already registered');
  });

  it('W12 lock refuses an open month, queued days and a second lock; then stamps the days', async () => {
    expect(PR.end < TODAY).toBe(true);
    expect(bsMonthRange(CM.bsYear, CM.bsMonth).end >= TODAY).toBe(true);
    world.as(world.users.U3);
    const actor = world.caller.current().actor;
    const cur = await withTx(world.db, world.scopeA1, actor, (tx) =>
      world.periods.ensurePeriod(tx, world.scopeA1, CM.bsYear, CM.bsMonth),
    );
    const past = await withTx(world.db, world.scopeA1, actor, (tx) =>
      world.periods.ensurePeriod(tx, world.scopeA1, PM.bsYear, PM.bsMonth),
    );
    await withTx(world.db, world.scopeA1, actor, (tx) =>
      enqueueAttendanceRecalc(
        tx,
        world.scopeA1,
        [{ employeeId: world.employees.E1, workDate: PAST }],
        'manual',
      ),
    );

    await expect(world.periodsAdmin.lock(cur.id, { expectedVersion: 1 })).rejects.toMatchObject({
      status: 409,
      response: { code: 'period_not_ended' },
    });
    await expect(world.periodsAdmin.lock(past.id, { expectedVersion: 1 })).rejects.toMatchObject({
      status: 409,
      response: { code: 'period_days_queued' },
    });

    await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`DELETE FROM ops.attendance_recalc_queue
             WHERE tenant_id = ${world.scopeA1.tenantId}
               AND organization_id = ${world.scopeA1.organizationId}
               AND employee_id = ${world.employees.E1}
               AND work_date = ${PAST}`,
      );
      await tx.insert(attendanceDays).values({
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        employeeId: world.employees.E1,
        workDate: PAST,
        dayKind: 'workday',
        status: 'present',
      });
    });

    const locked = await world.periodsAdmin.lock(past.id, { expectedVersion: 1 });
    expect(locked).toMatchObject({
      id: past.id,
      status: 'locked',
      lockCount: 1,
      lockedBy: world.users.U3,
      lockedByName: world.names.U3,
    });
    const dayRow = await world.ownerPool.query<{ period_id: string | null }>(
      `SELECT period_id FROM app.attendance_days
        WHERE tenant_id = $1 AND organization_id = $2
          AND employee_id = $3 AND work_date = $4`,
      [world.scopeA1.tenantId, world.scopeA1.organizationId, world.employees.E1, PAST],
    );
    expect(dayRow.rows[0]?.period_id).toBe(past.id);
    const auditRows = await world.ownerPool.query<{ action: string }>(
      `SELECT action FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'attendance_periods' AND entity_id = $2
          AND action = 'attendance.period.locked'`,
      [world.scopeA1.tenantId, past.id],
    );
    expect(auditRows.rows).toHaveLength(1);

    await expect(world.periodsAdmin.lock(past.id, { expectedVersion: 2 })).rejects.toMatchObject({
      status: 409,
      response: { code: 'period_locked' },
    });
    const lockedDays = await withTx(world.db, world.scopeA1, actor, (tx) =>
      world.days.lockedDays(tx, world.scopeA1, PR.start, PR.end),
    );
    expect(lockedDays).toEqual(new Set(daysFrom(PR.start, PR.end)));
    await expect(world.days.queueRange({ from: PAST, to: PAST })).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'period_locked',
        message: 'Part of this range is in a locked attendance period. Reopen the period first.',
      },
    });
  });

  it('W13 the period list shows the months that have started, to HR only', async () => {
    expect(bsMonthRange(CM.bsYear, CM.bsMonth).end >= TODAY).toBe(true);
    world.as(world.users.U3);
    expect(await world.periodsAdmin.list({})).toEqual([]);
    await world.periodsAdmin.ensure({});
    const rows = await world.periodsAdmin.list({});
    const months = Array.from({ length: CM.bsMonth }, (_, index) => CM.bsMonth - index);
    expect(rows.map((row) => row.bsMonth)).toEqual(months);
    expect(rows.map((row) => row.bsYear)).toEqual(months.map(() => CM.bsYear));
    for (const row of rows) {
      expect(row).toMatchObject({
        label: periodLabel(CM.bsYear, row.bsMonth),
        queuedDays: 0,
        registerStatus: null,
      });
    }
    await expect(world.periodsAdmin.list({ bsYear: 1999 })).rejects.toMatchObject({
      status: 400,
      response: { code: 'bad_request', message: 'Choose a year from 2000 to 2090.' },
    });
    world.as(world.users.U1);
    await expect(world.periodsAdmin.list({})).rejects.toMatchObject({
      status: 403,
      response: { code: 'forbidden' },
    });
  });
});
