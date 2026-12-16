import { randomUUID } from 'node:crypto';

import { attendanceDays } from '@bos/db';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { addDays } from '../shifts/shifts.rules';
import { createPeriodWorld, type PeriodWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const TODAY = '2026-12-07';
const PAST = '2026-11-02';
const PM = bsMonthOfDay(PAST);
const PR = bsMonthRange(PM.bsYear, PM.bsMonth);
const CUR = '2026-12-01';
const CM = bsMonthOfDay(CUR);
const PREV = addDays(PR.start, -1);
const PM2 = bsMonthOfDay(PREV);

let world: PeriodWorld;

beforeEach(async () => {
  world = await createPeriodWorld(drizzle);
});

afterEach(async () => {
  await world?.close();
});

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
  action: 'approve' | 'reject' | 'return',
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

async function lockPeriod(bsYear: number, bsMonth: number) {
  world.as(world.users.U3);
  const actor = world.caller.current().actor;
  const ref = await withTx(world.db, world.scopeA1, actor, (tx) =>
    world.periods.ensurePeriod(tx, world.scopeA1, bsYear, bsMonth),
  );
  return await world.periodsAdmin.lock(ref.id, { expectedVersion: 1 });
}

async function periodDto(id: string, bsYear: number) {
  world.as(world.users.U3);
  const rows = await world.periodsAdmin.ensure({ bsYear });
  const dto = rows.find((row) => row.id === id);
  if (dto === undefined) throw new Error(`period ${id} not found`);
  return dto;
}

describe('attendance period reopen', () => {
  it('W14 asking to reopen needs the right key, a locked period and no open request', async () => {
    expect(PR.end < TODAY).toBe(true);
    const past = await lockPeriod(PM.bsYear, PM.bsMonth);
    expect(past.version).toBe(2);
    const fake = {
      key: 'fake',
      canReopen: vi.fn(
        async (): Promise<{ ok: true } | { ok: false; code: string; message: string }> => ({
          ok: true,
        }),
      ),
      onReopened: vi.fn(() => Promise.resolve(undefined)),
    };
    world.periods.registerReopenListener(fake);

    world.as(world.users.U1);
    await expect(
      world.periodsAdmin.requestReopen(
        past.id,
        { expectedVersion: 2, scope: 'period_and_register', reason: 'Wrong import' },
        'r0',
      ),
    ).rejects.toMatchObject({ status: 403, response: { code: 'forbidden' } });

    world.as(world.users.U6);
    await expect(
      world.periodsAdmin.requestReopen(
        past.id,
        { expectedVersion: 2, scope: 'period_and_register', reason: 'Wrong import' },
        'r1',
      ),
    ).rejects.toMatchObject({ status: 403, response: { code: 'forbidden' } });

    const body = {
      expectedVersion: 2,
      scope: 'register_only' as const,
      reason: 'Wrong import',
    };
    const requested = await world.periodsAdmin.requestReopen(past.id, body, 'r2');
    expect(requested.reopenRequestId).not.toBeNull();
    expect(requested.status).toBe('locked');
    expect(fake.canReopen).toHaveBeenCalledWith(
      expect.anything(),
      world.scopeA1,
      past.id,
      'register_only',
    );

    const { rows: requests } = await world.ownerPool.query<{ facts: unknown }>(
      'SELECT facts FROM app.approval_requests WHERE id = $1',
      [requested.reopenRequestId],
    );
    expect(requests[0]?.facts).toEqual({ scope: 'register_only' });
    const { rows: steps } = await world.ownerPool.query<{
      seq: number;
      kind: string;
      role_key: string | null;
    }>(
      `SELECT seq, kind, role_key FROM app.approval_steps
        WHERE request_id = $1 ORDER BY seq`,
      [requested.reopenRequestId],
    );
    expect(steps).toEqual([
      { seq: 1, kind: 'role', role_key: 'finance' },
      { seq: 2, kind: 'role', role_key: 'management' },
    ]);

    world.as(world.users.U3);
    await expect(
      world.periodsAdmin.requestReopen(
        past.id,
        {
          expectedVersion: requested.version,
          scope: 'period_and_register',
          reason: 'Wrong import',
        },
        'r3',
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'reopen_already_requested',
        message: 'A request to reopen this period is already waiting for approval.',
      },
    });

    world.as(world.users.U6);
    const replay = await world.periodsAdmin.requestReopen(past.id, body, 'r2');
    expect(replay).toEqual(requested);
    const { rows: countRows } = await world.ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.approval_requests
        WHERE document_type = 'payroll_period_reopen' AND document_id = $1`,
      [past.id],
    );
    expect(countRows[0]?.n).toBe(1);

    world.as(world.users.U3);
    const actor = world.caller.current().actor;
    const cur = await withTx(world.db, world.scopeA1, actor, (tx) =>
      world.periods.ensurePeriod(tx, world.scopeA1, CM.bsYear, CM.bsMonth),
    );
    await expect(
      world.periodsAdmin.requestReopen(
        cur.id,
        { expectedVersion: 1, scope: 'period_and_register', reason: 'Wrong import' },
        'r6',
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'period_not_locked',
        message: 'This period is open. There is nothing to reopen.',
      },
    });

    const prev = await lockPeriod(PM2.bsYear, PM2.bsMonth);
    fake.canReopen.mockResolvedValueOnce({
      ok: false,
      code: 'register_consumed',
      message: 'Payroll has already used this register.',
    });
    world.as(world.users.U3);
    await expect(
      world.periodsAdmin.requestReopen(
        prev.id,
        { expectedVersion: 2, scope: 'period_and_register', reason: 'Wrong import' },
        'r7',
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'register_consumed',
        message: 'Payroll has already used this register.',
      },
    });
    const { rows: periodRows } = await world.ownerPool.query<{
      reopen_request_id: string | null;
    }>('SELECT reopen_request_id FROM app.attendance_periods WHERE id = $1', [prev.id]);
    expect(periodRows[0]?.reopen_request_id).toBeNull();
    const { rows: prevRequests } = await world.ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.approval_requests
        WHERE document_type = 'payroll_period_reopen' AND document_id = $1`,
      [prev.id],
    );
    expect(prevRequests[0]?.n).toBe(0);
  });

  it('W15 an approved reopen opens the period and calls the listeners; a refusal only clears the request', async () => {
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
    const past = await lockPeriod(PM.bsYear, PM.bsMonth);
    const dayQuery = () =>
      world.ownerPool.query<{ period_id: string | null }>(
        `SELECT period_id FROM app.attendance_days
          WHERE tenant_id = $1 AND organization_id = $2
            AND employee_id = $3 AND work_date = $4`,
        [world.scopeA1.tenantId, world.scopeA1.organizationId, world.employees.E1, PAST],
      );
    expect((await dayQuery()).rows[0]?.period_id).toBe(past.id);

    const fake = {
      key: 'fake',
      canReopen: vi.fn(
        async (): Promise<{ ok: true } | { ok: false; code: string; message: string }> => ({
          ok: true,
        }),
      ),
      onReopened: vi.fn(() => Promise.resolve(undefined)),
    };
    world.periods.registerReopenListener(fake);

    world.as(world.users.U3);
    const first = await world.periodsAdmin.requestReopen(
      past.id,
      { expectedVersion: 2, scope: 'period_and_register', reason: 'Wrong import' },
      'r1',
    );
    await act(world.users.U6, first.reopenRequestId!, 'approve');
    await act(world.users.U7, first.reopenRequestId!, 'approve');

    const opened = await periodDto(past.id, PM.bsYear);
    expect(opened).toMatchObject({
      status: 'open',
      lockedAt: null,
      lockedBy: null,
      reopenRequestId: null,
    });
    expect((await dayQuery()).rows[0]?.period_id).toBeNull();
    expect(fake.onReopened).toHaveBeenCalledTimes(1);
    expect(fake.onReopened).toHaveBeenCalledWith(
      expect.anything(),
      world.scopeA1,
      past.id,
      'period_and_register',
      'Wrong import',
    );
    const { rows: auditRows } = await world.ownerPool.query<{ meta: unknown }>(
      `SELECT meta FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_id = $2 AND action = 'attendance.period.reopened'`,
      [world.scopeA1.tenantId, past.id],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]?.meta).toEqual({ scope: 'period_and_register' });

    world.as(world.users.U3);
    const relocked = await world.periodsAdmin.lock(past.id, {
      expectedVersion: opened.version,
    });
    expect(relocked.lockCount).toBe(2);

    const second = await world.periodsAdmin.requestReopen(
      past.id,
      {
        expectedVersion: relocked.version,
        scope: 'period_and_register',
        reason: 'Wrong import again',
      },
      'r2',
    );
    await act(world.users.U6, second.reopenRequestId!, 'reject', 'Not this time');
    const refused = await periodDto(past.id, PM.bsYear);
    expect(refused).toMatchObject({
      status: 'locked',
      reopenRequestId: null,
      lockCount: 2,
    });
    expect(fake.onReopened).toHaveBeenCalledTimes(1);

    world.as(world.users.U6);
    const third = await world.periodsAdmin.requestReopen(
      past.id,
      {
        expectedVersion: refused.version,
        scope: 'register_only',
        reason: 'Second reopen',
      },
      'r3',
    );
    await act(world.users.U9, third.reopenRequestId!, 'approve');
    await act(world.users.U7, third.reopenRequestId!, 'approve');
    const registerOnly = await periodDto(past.id, PM.bsYear);
    expect(registerOnly).toMatchObject({
      status: 'locked',
      reopenRequestId: null,
    });
    expect(fake.onReopened).toHaveBeenCalledTimes(2);
    expect(fake.onReopened).toHaveBeenLastCalledWith(
      expect.anything(),
      world.scopeA1,
      past.id,
      'register_only',
      'Second reopen',
    );

    world.as(world.users.U3);
    const pending = await world.periodsAdmin.requestReopen(
      past.id,
      {
        expectedVersion: registerOnly.version,
        scope: 'period_and_register',
        reason: 'Third reopen',
      },
      'r4',
    );
    expect(pending.reopenRequestId).not.toBeNull();
    const actor = world.caller.current().actor;
    await withTx(world.db, world.scopeA1, actor, (tx) =>
      world.reopenSubject.onCancelled(tx, past.id, 'test'),
    );
    const cancelled = await periodDto(past.id, PM.bsYear);
    expect(cancelled).toMatchObject({
      status: 'locked',
      reopenRequestId: null,
    });
    expect(fake.onReopened).toHaveBeenCalledTimes(2);
  });
});
