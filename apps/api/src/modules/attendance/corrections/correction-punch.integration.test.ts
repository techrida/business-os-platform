import { randomUUID } from 'node:crypto';

import {
  attendanceCorrections,
  attendanceDeviceUsers,
  attendanceDevices,
  attendanceImportBatches,
  rawAttendanceLogs,
} from '@bos/db';
import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { addDays } from '../shifts/shifts.rules';
import { createPeriodWorld, type PeriodWorld } from '../periods/test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const TODAY = '2026-12-07';
const PAST = '2026-11-02';
const PM = bsMonthOfDay(PAST);
const PR = bsMonthRange(PM.bsYear, PM.bsMonth);
const T = (day: string, hhmm: string) => `${day}T${hhmm}:00+05:45`;

let world: PeriodWorld;

beforeAll(async () => {
  world = await createPeriodWorld(drizzle);
});

afterAll(async () => {
  await world?.close();
});

async function requestVersion(requestId: string): Promise<number> {
  const { rows } = await world.ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  return rows[0]!.version;
}

async function approve(userId: string, requestId: string): Promise<void> {
  const expectedVersion = await requestVersion(requestId);
  world.as(userId);
  await world.approvals.act(requestId, { action: 'approve', expectedVersion }, randomUUID());
}

describe('correction punch source and day detail', () => {
  it('W9 approved corrections reach the day as inputs; raw rows never change', async () => {
    expect(PR.end < TODAY).toBe(true);
    const scope = world.scopeA1;
    const employeeId = world.employees.E1;
    let deviceId = '';
    let rawLogId = '';

    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      const [device] = await tx
        .insert(attendanceDevices)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          name: 'Front door',
          serialNo: `SN-${randomUUID().slice(0, 8)}`,
          transport: 'file_import',
          createdBy: world.users.U3,
        })
        .returning({ id: attendanceDevices.id });
      deviceId = device!.id;
      await tx.insert(attendanceDeviceUsers).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        deviceId,
        deviceUserId: '7',
        employeeId,
        effectiveFrom: '2026-01-01',
        createdBy: world.users.U3,
      });
      const [batch] = await tx
        .insert(attendanceImportBatches)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          deviceId,
          format: 'zk_attlog',
          status: 'committed',
          committedAt: new Date(`${PAST}T12:00:00+05:45`),
          importedBy: world.users.U3,
        })
        .returning({ id: attendanceImportBatches.id });
      const [raw] = await tx
        .insert(rawAttendanceLogs)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          deviceId,
          deviceUserId: '7',
          punchedAt: new Date(T(PAST, '18:05')),
          batchId: batch!.id,
          payloadHash: randomUUID(),
        })
        .returning({ id: rawAttendanceLogs.id });
      rawLogId = raw!.id;
    });

    const rawCount = async () => {
      const { rows } = await world.ownerPool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.raw_attendance_logs
          WHERE tenant_id = $1 AND organization_id = $2`,
        [scope.tenantId, scope.organizationId],
      );
      return rows[0]?.n;
    };
    const rawRow = async () => {
      const { rows } = await world.ownerPool.query<{ row: unknown }>(
        `SELECT row_to_json(r) AS row FROM app.raw_attendance_logs r WHERE id = $1`,
        [rawLogId],
      );
      return rows[0]?.row;
    };

    world.as(world.users.U1);
    const openDraft = await world.corrections.create({
      workDate: PAST,
      kind: 'missed_punch',
      requestedIn: T(PAST, '09:15'),
      reason: 'Forgot to punch in',
    });
    const openSubmitted = await world.corrections.submit(
      openDraft.id,
      { expectedVersion: 1 },
      'k-w9-open',
    );
    const cancelledDraft = await world.corrections.create({
      workDate: PAST,
      kind: 'missed_punch',
      requestedIn: T(PAST, '10:30'),
      reason: 'Will cancel',
    });
    await world.corrections.cancel(cancelledDraft.id, { expectedVersion: 1 });
    let lockedId = '';
    await withTx(world.ownerDb, scope, systemActor('test'), async (tx) => {
      const [locked] = await tx
        .insert(attendanceCorrections)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          number: 'ATC-99999',
          employeeId,
          workDate: PAST,
          kind: 'missed_punch',
          requestedIn: new Date(T(PAST, '11:30')),
          reason: 'Locked period correction',
          status: 'approved',
          lockedPeriod: true,
          filedBy: world.users.U1,
          submittedAt: new Date(T(PAST, '11:40')),
          decidedAt: new Date(T(PAST, '11:45')),
          appliedAt: new Date(T(PAST, '11:45')),
        })
        .returning({ id: attendanceCorrections.id });
      lockedId = locked!.id;
    });

    await approve(world.users.U2, openSubmitted.approvalRequestId!);
    const rawCountBefore = await rawCount();
    const rawRowBefore = await rawRow();
    await approve(world.users.U3, openSubmitted.approvalRequestId!);
    expect(await rawCount()).toBe(rawCountBefore);
    expect(await rawRow()).toEqual(rawRowBefore);

    const from = new Date(T(PAST, '00:00'));
    const to = new Date(T(addDays(PAST, 1), '00:00'));
    const punches = await withTx(world.db, scope, world.caller.current().actor, (tx) =>
      world.inputs.punchesFor(tx, scope, employeeId, from, to),
    );
    expect(punches).toHaveLength(2);
    expect(punches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'correction',
          id: openDraft.id,
          at: new Date(T(PAST, '09:15')).toISOString(),
          direction: 'in',
          label: `Correction ${openDraft.number}`,
          photoMissing: false,
        }),
        expect.objectContaining({
          source: 'device_punch',
          id: rawLogId,
          at: new Date(T(PAST, '18:05')).toISOString(),
          direction: null,
          label: 'Device Front door',
          photoMissing: false,
        }),
      ]),
    );

    world.as(world.users.U3);
    const actor = world.caller.current().actor;
    await withTx(world.db, scope, actor, (tx) => world.days.drainBatch(tx, scope, world.clock()));
    const detail = await world.daysRead.detail(employeeId, { date: PAST });
    expect(detail.firstIn).toBe(new Date(T(PAST, '09:15')).toISOString());
    expect(detail.status).not.toBe('incomplete');
    expect(detail.corrections).toEqual([
      { id: openDraft.id, number: openDraft.number, status: 'approved' },
      { id: lockedId, number: 'ATC-99999', status: 'approved' },
    ]);
    expect(detail.corrections.some((row) => row.id === cancelledDraft.id)).toBe(false);
    expect(await rawCount()).toBe(rawCountBefore);
    expect(await rawRow()).toEqual(rawRowBefore);
  });
});
