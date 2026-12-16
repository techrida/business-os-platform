import { randomUUID } from 'node:crypto';

import { attendanceDays } from '@bos/db';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { createPeriodWorld, type PeriodWorld } from '../periods/test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const TODAY = '2026-12-07';
const PAST = '2026-11-02';
const PM = bsMonthOfDay(PAST);
const PR = bsMonthRange(PM.bsYear, PM.bsMonth);
const T = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:45`;

type CorrectionInput = Parameters<PeriodWorld['corrections']['create']>[0];

let world: PeriodWorld;

beforeEach(async () => {
  world = await createPeriodWorld(drizzle);
});

afterEach(async () => {
  await world?.close();
});

function draftInput(over: Partial<CorrectionInput> = {}): CorrectionInput {
  return {
    workDate: PAST,
    kind: 'missed_punch',
    requestedIn: T(PAST, '09:15'),
    reason: 'Forgot to punch in',
    ...over,
  };
}

async function requestVersion(requestId: string): Promise<number> {
  const { rows } = await world.ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  return rows[0]!.version;
}

async function act(
  userId: string,
  requestId: string,
  action: 'approve' | 'return' | 'reject',
  comment?: string,
): Promise<void> {
  const expectedVersion = await requestVersion(requestId);
  world.as(userId);
  await world.approvals.act(
    requestId,
    {
      action,
      expectedVersion,
      ...(comment === undefined ? {} : { comment }),
    },
    randomUUID(),
  );
}

async function submittedCorrection(key: string) {
  world.as(world.users.U1);
  const draft = await world.corrections.create(draftInput());
  return await world.corrections.submit(draft.id, { expectedVersion: 1 }, key);
}

async function queueRows(workDate: string) {
  const { rows } = await world.ownerPool.query<{
    employee_id: string;
    work_date: string;
    reason: string;
  }>(
    `SELECT employee_id, work_date::text AS work_date, reason
       FROM ops.attendance_recalc_queue
      WHERE tenant_id = $1 AND organization_id = $2 AND work_date = $3`,
    [world.scopeA1.tenantId, world.scopeA1.organizationId, workDate],
  );
  return rows;
}

async function lockPastPeriod() {
  world.as(world.users.U3);
  const actor = world.caller.current().actor;
  const period = await withTx(world.db, world.scopeA1, actor, (tx) =>
    world.periods.ensurePeriod(tx, world.scopeA1, PM.bsYear, PM.bsMonth),
  );
  return await world.periodsAdmin.lock(period.id, { expectedVersion: 1 });
}

describe('attendance correction approval subject', () => {
  it('W7 manager step, HR approval queues the day, return and resubmit, reject', async () => {
    expect(PR.end < TODAY).toBe(true);

    const first = await submittedCorrection('k-w7-a');
    await act(world.users.U2, first.approvalRequestId!, 'approve');
    world.as(world.users.U3);
    expect((await world.corrections.get(first.id)).status).toBe('manager_approved');
    await act(world.users.U3, first.approvalRequestId!, 'approve');
    const approved = await world.corrections.get(first.id);
    expect(approved.status).toBe('approved');
    expect(approved.appliedAt).not.toBeNull();
    expect(approved.decidedAt).not.toBeNull();
    const queued = await queueRows(PAST);
    expect(queued).toEqual([
      { employee_id: world.employees.E1, work_date: PAST, reason: 'correction' },
    ]);

    await world.ownerPool.query(
      `DELETE FROM ops.attendance_recalc_queue
        WHERE tenant_id = $1 AND organization_id = $2`,
      [world.scopeA1.tenantId, world.scopeA1.organizationId],
    );

    const second = await submittedCorrection('k-w7-b');
    await act(world.users.U2, second.approvalRequestId!, 'approve');
    await act(world.users.U3, second.approvalRequestId!, 'return', 'Please add the reason');
    world.as(world.users.U3);
    const returned = await world.corrections.get(second.id);
    expect(returned.status).toBe('returned');
    world.as(world.users.U1);
    const edited = await world.corrections.update(second.id, {
      expectedVersion: returned.version,
      correction: draftInput({ reason: 'Corrected reason' }),
    });
    const resubmitted = await world.corrections.submit(
      second.id,
      { expectedVersion: edited.version },
      'k-w7-b2',
    );
    expect(resubmitted.status).toBe('submitted');
    expect(resubmitted.approvalRequestId).not.toBe(second.approvalRequestId);

    const third = await submittedCorrection('k-w7-c');
    await act(world.users.U2, third.approvalRequestId!, 'reject', 'Not this day');
    world.as(world.users.U3);
    const rejected = await world.corrections.get(third.id);
    expect(rejected.status).toBe('rejected');
    expect(rejected.decidedAt).not.toBeNull();
    expect(await queueRows(PAST)).toEqual([]);
  });

  it('W8 a locked month changes the outcome', async () => {
    expect(PR.end < TODAY).toBe(true);

    await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
      await tx.insert(attendanceDays).values({
        tenantId: world.scopeA1.tenantId,
        organizationId: world.scopeA1.organizationId,
        employeeId: world.employees.E1,
        workDate: PAST,
        dayKind: 'workday',
        status: 'present',
        workedMinutes: 480,
      });
    });

    // (a) submitted while open, approved by the manager, then the period is locked.
    const first = await submittedCorrection('k-w8-a');
    await act(world.users.U2, first.approvalRequestId!, 'approve');
    await lockPastPeriod();
    await expect(act(world.users.U3, first.approvalRequestId!, 'approve')).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'period_locked',
        message:
          'This day is now in a locked attendance period. Return the correction so it can be sent again.',
      },
    });
    world.as(world.users.U3);
    expect((await world.corrections.get(first.id)).status).toBe('manager_approved');

    // (b) submitted after the lock: three steps; no queue row and the day row is untouched.
    const { rows: periods } = await world.ownerPool.query<{ id: string }>(
      `SELECT id FROM app.attendance_periods
        WHERE tenant_id = $1 AND organization_id = $2 AND bs_year = $3 AND bs_month = $4`,
      [world.scopeA1.tenantId, world.scopeA1.organizationId, PM.bsYear, PM.bsMonth],
    );
    const periodId = periods[0]!.id;
    const dayQuery = () =>
      world.ownerPool.query<{
        id: string;
        status: string;
        worked_minutes: number;
        first_in: Date | null;
        last_out: Date | null;
        period_id: string | null;
      }>(
        `SELECT id, status, worked_minutes, first_in, last_out, period_id
           FROM app.attendance_days
          WHERE tenant_id = $1 AND organization_id = $2
            AND employee_id = $3 AND work_date = $4`,
        [world.scopeA1.tenantId, world.scopeA1.organizationId, world.employees.E1, PAST],
      );
    const dayBefore = (await dayQuery()).rows[0];
    expect(dayBefore?.period_id).toBe(periodId);

    const second = await submittedCorrection('k-w8-b');
    await act(world.users.U2, second.approvalRequestId!, 'approve');
    await act(world.users.U3, second.approvalRequestId!, 'approve');
    await act(world.users.U7, second.approvalRequestId!, 'approve');
    world.as(world.users.U3);
    const lockedApproved = await world.corrections.get(second.id);
    expect(lockedApproved.status).toBe('approved');
    expect(lockedApproved.lockedPeriod).toBe(true);
    expect(await queueRows(PAST)).toEqual([]);
    expect((await dayQuery()).rows[0]).toEqual(dayBefore);

    // (c) submitted after the lock; the period is reopened before the last step.
    const third = await submittedCorrection('k-w8-c');
    await act(world.users.U2, third.approvalRequestId!, 'approve');
    await act(world.users.U3, third.approvalRequestId!, 'approve');
    await withTx(world.ownerDb, world.scopeA1, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.attendance_periods
              SET status = 'open', locked_at = NULL, locked_by = NULL,
                  reopen_request_id = NULL, updated_at = now()
            WHERE id = ${periodId}`,
      );
      await tx.execute(
        sql`UPDATE app.attendance_days SET period_id = NULL WHERE period_id = ${periodId}`,
      );
    });
    await act(world.users.U7, third.approvalRequestId!, 'approve');
    world.as(world.users.U3);
    const reopenedApproved = await world.corrections.get(third.id);
    expect(reopenedApproved.status).toBe('approved');
    expect(reopenedApproved.lockedPeriod).toBe(false);
    expect(await queueRows(PAST)).toEqual([
      { employee_id: world.employees.E1, work_date: PAST, reason: 'correction' },
    ]);
  });
});
