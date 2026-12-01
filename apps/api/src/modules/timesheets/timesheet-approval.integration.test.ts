// Integration tests of the two-stage timesheet approval (US-211, D-P5-07, D-P5-11) and the labour rollup on a real
// Postgres, through the real approvals engine and TimesheetEntrySubject. Setup in test/harness.ts: no principal is
// given approvals.requests.act beyond its role's defaults, so the head, the Project Manager and the Operations Head
// act on the production route. Run:
//   pnpm --filter @bos/api exec vitest run src/modules/timesheets/timesheet-approval.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  BulkTimesheetDecisionResultSchema,
  ProjectLabourRollupDtoSchema,
  TimesheetEntryDtoSchema,
  rateInForce,
} from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  act,
  bodyOf,
  entryBody,
  entryRow,
  httpErrorOf,
  latestRequestOf,
  newProject,
  rateFor,
  requestVersion,
  setUp,
  stepsOf,
  submittedEntry,
  type Harness,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const connect = (url: string) => {
  const pool = new Pool({ connectionString: url, max: 8 });
  return { pool, db: drizzle({ client: pool }), end: () => pool.end() };
};

let h: Harness;
/** Managed by U.pm, team U.emp, U.emp2, U.mgrSelf. */
let project: string;

beforeAll(async () => {
  h = await setUp(connect);
  project = await newProject(h, {
    pm: h.U.pm,
    members: [h.U.emp, h.U.emp2, h.U.mgrSelf],
    status: 'active',
  });
  // U.emp has a rate from January (cost 500, billable 1250); U.emp2 has none (the "no rate in force" case).
  await rateFor(h, h.U.emp, '2026-01-01', '500', '1250');
});

beforeEach(() => {
  h.resetRoles();
});

afterAll(async () => {
  await h?.done();
});

const bulk = (
  user: string,
  role: Parameters<Harness['as']>[1],
  decision: 'approve' | 'return' | 'reject',
  items: { approvalRequestId: string; expectedVersion: number }[],
  comment?: string,
) => {
  h.as(user, role);
  return h.entries.decide({ decision, items, ...(comment === undefined ? {} : { comment }) });
};

describe('routing (D-P5-11)', () => {
  it('routes stage 1 to the department head and stage 2 to the Project Manager', async () => {
    const { id, requestId } = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    expect(await stepsOf(h, requestId)).toEqual([
      { kind: 'department_head', roleKey: null, userId: h.U.head },
      { kind: 'fact_user', roleKey: null, userId: h.U.pm },
    ]);
    const request = await latestRequestOf(h, id);
    expect(request.id).toBe(requestId);
    expect(request.sodUserIds).toEqual([h.U.emp]);
    expect(request.facts).toEqual({
      departmentId: h.dept.eng,
      projectManagerUserId: h.U.pm,
      projectId: project,
      hours: '8.00',
      billable: true,
    });
  });

  it('escalates stage 2 to operations_head when the department head is the Project Manager', async () => {
    const p = await newProject(h, { pm: h.U.headPm, members: [h.U.empB], status: 'active' });
    const { requestId } = await submittedEntry(h, h.U.empB, 'operations_officer', p);
    expect(await stepsOf(h, requestId)).toEqual([
      { kind: 'department_head', roleKey: null, userId: h.U.headPm },
      { kind: 'fact_user', roleKey: 'operations_head', userId: null },
    ]);
  });

  it('escalates stage 2 to operations_head when the submitter is the Project Manager', async () => {
    const { requestId } = await submittedEntry(h, h.U.pm, 'pmo', project);
    expect(await stepsOf(h, requestId)).toEqual([
      { kind: 'department_head', roleKey: null, userId: h.U.head },
      { kind: 'fact_user', roleKey: 'operations_head', userId: null },
    ]);
  });
});

describe('separation of duties and order', () => {
  it('refuses self-approval with 403 separation_of_duties', async () => {
    // No Operations Head: stage 1 of a headless department escalates to Management, which the submitter holds.
    h.roles.operations_head = [];
    h.roles.management = [h.U.mgmt, h.U.mgrSelf];
    const { id, requestId } = await submittedEntry(h, h.U.mgrSelf, 'management', project);
    const error = await httpErrorOf(act(h, h.U.mgrSelf, 'management', requestId, 'approve'));
    expect(error.getStatus()).toBe(403);
    expect(bodyOf(error)).toMatchObject({ code: 'forbidden', reason: 'separation_of_duties' });
    expect((await entryRow(h, id)).status).toBe('submitted');
  });

  it('enforces the order: the PM cannot act on stage 1; stage 1 through the inbox moves the entry on', async () => {
    const { id, requestId } = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    // The engine shows a request to the PM only once stage 2 is theirs, so its inbox route answers 404. The bulk
    // endpoint has already found the request in the entity, so it says not_permitted rather than not_found.
    expect((await httpErrorOf(act(h, h.U.pm, 'pmo', requestId, 'approve'))).getStatus()).toBe(404);
    const version = await requestVersion(h, requestId);
    expect(
      await bulk(h.U.pm, 'pmo', 'approve', [
        { approvalRequestId: requestId, expectedVersion: version },
      ]),
    ).toEqual({ results: [{ approvalRequestId: requestId, outcome: 'not_permitted' }] });
    expect((await entryRow(h, id)).status).toBe('submitted');

    await act(h, h.U.head, 'operations_officer', requestId, 'approve');
    const row = await entryRow(h, id);
    expect(row).toMatchObject({ status: 'line_manager_approved', lineManagerApprovedBy: h.U.head });
    expect(row.lineManagerApprovedAt).not.toBeNull();
    expect(row.approvedBy).toBeNull();
  });

  it('moves stage 1 through the bulk endpoint too, without one item aborting the others', async () => {
    const a = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    const b = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    const result = await bulk(h.U.head, 'operations_officer', 'approve', [
      { approvalRequestId: a.requestId, expectedVersion: await requestVersion(h, a.requestId) },
      { approvalRequestId: b.requestId, expectedVersion: 99 },
      { approvalRequestId: randomUUID(), expectedVersion: 1 },
    ]);
    expect(BulkTimesheetDecisionResultSchema.parse(result)).toEqual(result);
    expect(result.results.map((r) => r.outcome)).toEqual(['done', 'stale', 'not_found']);
    expect((await entryRow(h, a.id)).status).toBe('line_manager_approved');
    expect((await entryRow(h, b.id)).status).toBe('submitted');
  });

  it('lets the Operations Head decide an escalated stage 2 without approvals.requests.act', async () => {
    const { id, requestId } = await submittedEntry(h, h.U.pm, 'pmo', project, {
      workDate: '2026-11-03',
    });
    await rateFor(h, h.U.pm, '2026-01-01', '800');
    await act(h, h.U.head, 'operations_officer', requestId, 'approve');
    await act(h, h.U.ops, 'operations_head', requestId, 'approve');
    expect(await entryRow(h, id)).toMatchObject({ status: 'approved', approvedBy: h.U.ops });
  });
});

describe('final approval freezes the rate (D-P5-07)', () => {
  it('freezes cost and billable figures, and a later rate change does not touch them', async () => {
    const { id, requestId } = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    await act(h, h.U.head, 'operations_officer', requestId, 'approve');
    await act(h, h.U.pm, 'pmo', requestId, 'approve');
    const approved = await entryRow(h, id);
    expect(approved).toMatchObject({
      status: 'approved',
      approvedBy: h.U.pm,
      lineManagerApprovedBy: h.U.head,
      frozenCostRate: '500.000000',
      costCurrency: 'NPR',
      computedCost: '4000.00',
      frozenBillableRate: '1250.000000',
      computedBillableAmount: '10000.00',
    });

    // From before the work date (2026-11-02): the rate in force for that date really changes.
    await rateFor(h, h.U.emp, '2026-11-01', '700', '1500');
    h.as(h.U.fin, 'finance');
    expect(rateInForce(await h.rates.list(h.U.emp), '2026-11-02')?.hourlyRate).toBe('700.000000');
    expect(await entryRow(h, id)).toMatchObject({
      frozenCostRate: '500.000000',
      computedCost: '4000.00',
      frozenBillableRate: '1250.000000',
      computedBillableAmount: '10000.00',
      costRateId: approved.costRateId,
    });
  });

  it('answers a clean 409 when no rate is in force, and the decision rolls back', async () => {
    const { id, requestId } = await submittedEntry(h, h.U.emp2, 'operations_officer', project);
    await act(h, h.U.head, 'operations_officer', requestId, 'approve');
    const version = await requestVersion(h, requestId);
    const error = await httpErrorOf(act(h, h.U.pm, 'pmo', requestId, 'approve'));
    expect(error.getStatus()).toBe(409);
    expect(bodyOf(error).code).toBe('conflict');
    expect(bodyOf(error).message).toContain('Finance must add a cost rate');
    expect((await entryRow(h, id)).status).toBe('line_manager_approved');
    expect(await requestVersion(h, requestId)).toBe(version);

    // Through the bulk endpoint the same refusal is `refused` with the reason, not `stale`: nothing moved.
    const result = await bulk(h.U.pm, 'pmo', 'approve', [
      { approvalRequestId: requestId, expectedVersion: version },
    ]);
    expect(BulkTimesheetDecisionResultSchema.parse(result)).toEqual(result);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toMatchObject({ approvalRequestId: requestId, outcome: 'refused' });
    expect(result.results[0]?.message).toContain('Finance must add a cost rate');
    expect(await requestVersion(h, requestId)).toBe(version);
  });
});

describe('return and resubmit', () => {
  it('needs a reason, unlocks the entry for edit, and a resubmission gets a fresh request with stage 1 cleared', async () => {
    const { id, requestId } = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    await act(h, h.U.head, 'operations_officer', requestId, 'approve');
    expect((await httpErrorOf(act(h, h.U.pm, 'pmo', requestId, 'return'))).getStatus()).toBe(400);
    await act(h, h.U.pm, 'pmo', requestId, 'return', 'Split this across two days');
    const returned = await entryRow(h, id);
    expect(returned).toMatchObject({
      status: 'returned',
      decisionReason: 'Split this across two days',
      lineManagerApprovedBy: h.U.head,
    });

    h.as(h.U.emp, 'operations_officer');
    const edited = await h.entries.update(
      id,
      returned.version,
      entryBody(project, { quantity: '4' }),
      randomUUID(),
    );
    const [resubmitted] = await h.entries.submit(
      [{ id, expectedVersion: edited.version }],
      randomUUID(),
    );
    expect(resubmitted!.approvalRequestId).not.toBe(requestId);
    expect(await entryRow(h, id)).toMatchObject({
      status: 'submitted',
      hours: '4.00',
      lineManagerApprovedBy: null,
      lineManagerApprovedAt: null,
      decisionReason: null,
    });
  });
});

describe('cost visibility', () => {
  // Runs after the rate change above: U.emp's rate on 2026-11-02 is now 700 (billable 1500).
  it('hides cost fields from a caller without timesheet.cost.read, and shows them to Finance', async () => {
    const { id, requestId } = await submittedEntry(h, h.U.emp, 'operations_officer', project, {
      billable: false,
    });
    await act(h, h.U.head, 'operations_officer', requestId, 'approve');
    await act(h, h.U.pm, 'pmo', requestId, 'approve');

    for (const [user, role] of [
      [h.U.emp, 'operations_officer'],
      [h.U.ops, 'operations_head'],
    ] as const) {
      h.as(user, role);
      const dto = await h.entries.get(id);
      expect(TimesheetEntryDtoSchema.parse(dto)).toEqual(dto);
      for (const key of [
        'frozenCostRate',
        'computedCost',
        'frozenBillableRate',
        'computedBillableAmount',
      ]) {
        expect(dto).not.toHaveProperty(key);
      }
    }
    h.as(h.U.fin, 'finance');
    const finView = await h.entries.get(id);
    expect(TimesheetEntryDtoSchema.parse(finView)).toEqual(finView);
    // A non-billable entry freezes the billable rate and a zero amount.
    expect(await h.entries.get(id)).toMatchObject({
      frozenCostRate: '700.000000',
      computedCost: '5600.00',
      frozenBillableRate: '1500.000000',
      computedBillableAmount: '0.00',
    });
  });
});

describe('labour rollup (US-211)', () => {
  it('gives Finance hours, cost and budget; the PM hours only; anyone else 403', async () => {
    // A PM without project.cost.read (PMO holds it, so this PM is an operations officer).
    const p = await newProject(h, { pm: h.U.empB, members: [h.U.emp], status: 'active' });
    const approved = await submittedEntry(h, h.U.emp, 'operations_officer', p, {
      workDate: '2026-11-04',
      quantity: '2',
    });
    await act(h, h.U.head, 'operations_officer', approved.requestId, 'approve');
    await act(h, h.U.empB, 'operations_officer', approved.requestId, 'approve');
    await submittedEntry(h, h.U.emp, 'operations_officer', p, { quantity: '3', billable: false });

    h.as(h.U.fin, 'finance');
    const finRollup = await h.entries.rollup(p);
    expect(ProjectLabourRollupDtoSchema.parse(finRollup)).toEqual(finRollup);
    expect(finRollup).toEqual({
      projectId: p,
      approvedHours: '2.00',
      billableHours: '2.00',
      nonBillableHours: '0.00',
      pendingHours: '3.00',
      currencies: [{ currency: 'NPR', labourCost: '1400.00', billableAmount: '3000.00' }],
      budget: { budgetTotal: '250000.00', budgetCurrency: 'NPR' },
    });

    h.as(h.U.empB, 'operations_officer');
    const pmView = await h.entries.rollup(p);
    expect(ProjectLabourRollupDtoSchema.parse(pmView)).toEqual(pmView);
    expect(pmView).toEqual({
      projectId: p,
      approvedHours: '2.00',
      billableHours: '2.00',
      nonBillableHours: '0.00',
      pendingHours: '3.00',
      budget: {},
    });

    // Neither the PM nor a cost reader: an employee on the team, and one off it.
    for (const user of [h.U.emp, h.U.emp2]) {
      h.as(user, 'operations_officer');
      expect((await httpErrorOf(h.entries.rollup(p))).getStatus()).toBe(403);
    }
  });
});
