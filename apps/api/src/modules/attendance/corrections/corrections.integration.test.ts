import { randomUUID } from 'node:crypto';

import { bsMonthOfDay, bsMonthRange } from '@bos/locale';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withTx } from '../../../platform/db/tx';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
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

async function approve(userId: string, requestId: string): Promise<void> {
  const expectedVersion = await requestVersion(requestId);
  world.as(userId);
  await world.approvals.act(requestId, { action: 'approve', expectedVersion }, randomUUID());
}

function bindCaller(identityUserId: string): void {
  const principal = world.caller.current().principal;
  bindIdentity({
    tenantId: world.scopeA1.tenantId,
    organizationId: world.scopeA1.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    userId: identityUserId,
    roles: [],
    departmentId: null,
    tokenExp: 2_000_000_000,
  });
  bindPrincipal(principal);
}

describe('attendance corrections', () => {
  it('W1 a draft gets a number; bad times, future days and missing records are refused', async () => {
    expect(PR.end < TODAY).toBe(true);
    world.as(world.users.U1);
    const draft = await world.corrections.create(draftInput());
    expect(draft.number.startsWith('ATC')).toBe(true);
    expect(draft).toMatchObject({
      status: 'draft',
      filedBy: world.users.U1,
      employee: { id: world.employees.E1 },
      evidenceDocumentIds: [],
    });

    await expect(
      world.corrections.create(draftInput({ workDate: '2026-12-08' })),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: 'bad_request',
        message: 'A correction can only be for today or an earlier day.',
      },
    });

    world.as(world.users.U4);
    await expect(world.corrections.create(draftInput())).rejects.toMatchObject({
      status: 409,
      response: { code: 'no_employee_record' },
    });

    world.as(world.users.U3);
    const byHr = await world.corrections.create(draftInput({ employeeId: world.employees.E1 }));
    expect(byHr.employee.id).toBe(world.employees.E1);
    expect(byHr.filedBy).toBe(world.users.U3);
    expect(byHr.status).toBe('draft');

    world.as(world.users.U5);
    await expect(
      world.corrections.create(draftInput({ employeeId: world.employees.E1 })),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found', message: 'Employee not found' },
    });
  });

  it('W2 only drafts and returned corrections change', async () => {
    world.as(world.users.U1);
    const draft = await world.corrections.create(draftInput());
    const updated = await world.corrections.update(draft.id, {
      expectedVersion: 1,
      correction: draftInput({
        requestedIn: T(PAST, '09:30'),
        reason: 'Changed time',
      }),
    });
    expect(updated.version).toBe(2);
    expect(updated.requestedIn).toBe(new Date(T(PAST, '09:30')).toISOString());

    await expect(
      world.corrections.update(draft.id, {
        expectedVersion: 1,
        correction: draftInput({ requestedIn: T(PAST, '09:45') }),
      }),
    ).rejects.toMatchObject({ status: 409 });

    await expect(
      world.corrections.update(draft.id, {
        expectedVersion: 2,
        correction: draftInput({ employeeId: world.employees.E5 }),
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'bad_request', message: 'A correction cannot move to another person.' },
    });

    const submitted = await world.corrections.submit(draft.id, { expectedVersion: 2 }, 'k-w2');
    expect(submitted.status).toBe('submitted');
    await expect(
      world.corrections.update(draft.id, {
        expectedVersion: submitted.version,
        correction: draftInput(),
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'correction_not_editable',
        message: 'This correction can no longer be changed.',
      },
    });
  });

  it('W3 submit asks the line manager with the frozen facts; a replay changes nothing', async () => {
    world.as(world.users.U1);
    const draft = await world.corrections.create(draftInput());
    const first = await world.corrections.submit(draft.id, { expectedVersion: 1 }, 'k1');
    const replay = await world.corrections.submit(draft.id, { expectedVersion: 1 }, 'k1');
    expect(replay).toEqual(first);
    expect(first).toMatchObject({ status: 'submitted', lockedPeriod: false });
    expect(first.submittedAt).not.toBeNull();

    const { rows: requests } = await world.ownerPool.query<{
      title: string;
      facts: unknown;
      snapshot: Record<string, unknown>;
    }>(
      `SELECT title, facts, snapshot FROM app.approval_requests
        WHERE id = $1`,
      [first.approvalRequestId],
    );
    const request = requests[0]!;
    expect(request.facts).toEqual({
      lineManagerUserId: world.users.U2,
      lockedPeriod: false,
    });
    expect(Object.keys(request.snapshot).sort()).toEqual([
      'employeeName',
      'kind',
      'requestedIn',
      'requestedOut',
      'workDate',
    ]);
    expect(request.title).toBe(`Attendance correction ${first.number}: Anita Break, ${PAST}`);
    const { rows: steps } = await world.ownerPool.query<{
      seq: number;
      kind: string;
      role_key: string | null;
      user_id: string | null;
    }>(
      `SELECT seq, kind, role_key, user_id FROM app.approval_steps
        WHERE request_id = $1 ORDER BY seq`,
      [first.approvalRequestId],
    );
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ seq: 1, kind: 'fact_user', user_id: world.users.U2 });
    expect(steps[1]).toMatchObject({ seq: 2, kind: 'role', role_key: 'hr', user_id: null });

    const { rows: countRows } = await world.ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.approval_requests
        WHERE document_type = 'attendance_correction' AND document_id = $1`,
      [draft.id],
    );
    expect(countRows[0]?.n).toBe(1);
  });

  it('W4 a correction for a locked month adds the Management step', async () => {
    world.as(world.users.U3);
    const actor = world.caller.current().actor;
    const period = await withTx(world.db, world.scopeA1, actor, (tx) =>
      world.periods.ensurePeriod(tx, world.scopeA1, PM.bsYear, PM.bsMonth),
    );
    await world.periodsAdmin.lock(period.id, { expectedVersion: 1 });

    world.as(world.users.U1);
    const draft = await world.corrections.create(draftInput());
    const submitted = await world.corrections.submit(draft.id, { expectedVersion: 1 }, 'k-w4');
    expect(submitted.lockedPeriod).toBe(true);
    const { rows: requests } = await world.ownerPool.query<{ facts: unknown }>(
      'SELECT facts FROM app.approval_requests WHERE id = $1',
      [submitted.approvalRequestId],
    );
    expect(requests[0]?.facts).toMatchObject({ lockedPeriod: true });
    const { rows: steps } = await world.ownerPool.query<{
      seq: number;
      kind: string;
      role_key: string | null;
      reason: string;
    }>(
      `SELECT seq, kind, role_key, reason FROM app.approval_steps
        WHERE request_id = $1 ORDER BY seq`,
      [submitted.approvalRequestId],
    );
    expect(steps).toHaveLength(3);
    expect(steps[2]).toMatchObject({
      seq: 3,
      kind: 'role',
      role_key: 'management',
      reason: 'The correction is for a locked attendance period',
    });
  });

  it('W5 cancel follows the state table; nobody approves their own correction', async () => {
    world.as(world.users.U1);
    const draft = await world.corrections.create(draftInput());
    const cancelledDraft = await world.corrections.cancel(draft.id, { expectedVersion: 1 });
    expect(cancelledDraft.status).toBe('cancelled');

    const second = await world.corrections.create(draftInput());
    const secondSubmitted = await world.corrections.submit(
      second.id,
      { expectedVersion: 1 },
      'k-w5-b',
    );
    const cancelledSubmitted = await world.corrections.cancel(second.id, {
      expectedVersion: secondSubmitted.version,
    });
    expect(cancelledSubmitted.status).toBe('cancelled');
    const { rows: cancelledRequest } = await world.ownerPool.query<{ status: string }>(
      'SELECT status FROM app.approval_requests WHERE id = $1',
      [secondSubmitted.approvalRequestId],
    );
    expect(cancelledRequest[0]?.status).toBe('cancelled');

    const third = await world.corrections.create(draftInput());
    const thirdSubmitted = await world.corrections.submit(
      third.id,
      { expectedVersion: 1 },
      'k-w5-c',
    );
    await approve(world.users.U2, thirdSubmitted.approvalRequestId!);
    await approve(world.users.U3, thirdSubmitted.approvalRequestId!);
    world.as(world.users.U1);
    const approved = await world.corrections.get(third.id);
    expect(approved.status).toBe('approved');
    await expect(
      world.corrections.cancel(third.id, { expectedVersion: approved.version }),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'correction_status_invalid',
        message: 'This correction cannot do that now.',
      },
    });

    world.roles.hr = [world.users.U3];
    world.as(world.users.U3);
    const own = await world.corrections.create(draftInput({ employeeId: world.employees.E1 }));
    await expect(
      world.corrections.submit(own.id, { expectedVersion: 1 }, 'k-w5-d'),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        code: 'NO_ELIGIBLE_APPROVER',
        message:
          'Nobody can approve this correction yet. Ask an administrator to check the approvers.',
      },
    });
    expect((await world.corrections.get(own.id)).status).toBe('draft');
  });

  it('W6 the employee, the manager and HR see a correction; others do not', async () => {
    world.as(world.users.U1);
    const draft = await world.corrections.create(draftInput());
    await world.corrections.submit(draft.id, { expectedVersion: 1 }, 'k-w6');

    for (const userId of [world.users.U1, world.users.U2, world.users.U3]) {
      world.as(userId);
      expect((await world.corrections.get(draft.id)).id).toBe(draft.id);
    }
    world.as(world.users.U5);
    await expect(world.corrections.get(draft.id)).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found', message: 'Attendance correction not found' },
    });

    const paging = { limit: 50, offset: 0 } as const;
    world.as(world.users.U1);
    expect(
      (await world.corrections.list({ view: 'mine', ...paging })).items.map((x) => x.id),
    ).toContain(draft.id);
    world.as(world.users.U2);
    const team = await world.corrections.list({ view: 'team', ...paging });
    expect(team.items.map((x) => x.id)).toEqual([draft.id]);
    expect(team.total).toBe(1);
    world.as(world.users.U3);
    const all = await world.corrections.list({ view: 'all', ...paging });
    expect(all.items.map((x) => x.id)).toEqual([draft.id]);
    expect(all.total).toBe(1);
    world.as(world.users.U5);
    expect(await world.corrections.list({ view: 'all', ...paging })).toEqual({
      items: [],
      total: 0,
    });
  });

  it('W10 files attach to drafts only and are read with the correction', async () => {
    world.as(world.users.U1);
    const actor = world.caller.current().actor;
    const draft = await world.corrections.create(draftInput());
    const submittedDraft = await world.corrections.create(draftInput());
    const submitted = await world.corrections.submit(
      submittedDraft.id,
      { expectedVersion: 1 },
      'k-w10',
    );

    expect(
      await withTx(world.db, world.scopeA1, actor, (tx) =>
        world.policy.canAttach(world.scopeA1, draft.id, tx),
      ),
    ).toBe(true);
    expect(
      await withTx(world.db, world.scopeA1, actor, (tx) =>
        world.policy.canAttach(world.scopeA1, submitted.id, tx),
      ),
    ).toBe(false);

    const resource = await runWithRequestStore('h22-resource', async () => {
      bindCaller(world.users.U1);
      return await world.policy.resource(world.scopeA1, draft.id);
    });
    expect(resource).toMatchObject({
      tenantId: world.scopeA1.tenantId,
      organizationId: world.scopeA1.organizationId,
      ownerUserId: world.users.U1,
    });
    expect(resource?.managerUserIds).toContain(world.users.U2);

    const created = await runWithRequestStore('h22-upload', async () => {
      bindCaller(world.users.U1);
      return await withTx(world.db, world.scopeA1, actor, (tx) =>
        world.documents.create(tx, {
          ownerType: 'attendance_correction',
          ownerId: draft.id,
          filename: 'note.pdf',
          declaredMime: 'application/pdf',
          sizeBytes: 120,
        }),
      );
    });
    const after = await world.corrections.get(draft.id);
    expect(after.evidenceDocumentIds).toContain(created.documentId);
  });
});
