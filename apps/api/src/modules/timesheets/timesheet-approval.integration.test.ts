// Integration tests of the two-stage timesheet approval (US-211, D-P5-07, D-P5-11) and the labour rollup on a real
// Postgres, through the real approvals engine and TimesheetEntrySubject. Setup in test/harness.ts: no principal is
// given approvals.requests.act beyond its role's defaults, so the head, the Project Manager and the Operations Head
// act on the production route. A case that depends on a cost rate makes its own employee and rate, so each case
// passes alone. Run:
//   pnpm --filter @bos/api exec vitest run src/modules/timesheets/timesheet-approval.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  BulkTimesheetDecisionResultSchema,
  ProjectLabourRollupDtoSchema,
  TimesheetEntryDtoSchema,
  rateInForce,
  type WorkflowSpec,
} from '@bos/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { StepUpRequiredException } from '../../platform/auth/step-up';
import { TIMESHEET_ENTRY_WORKFLOW_SPEC } from '../access-settings/access-catalogue';
import {
  SIGNED_IN_RECENTLY,
  act,
  bodyOf,
  entryBody,
  entryRow,
  httpErrorOf,
  latestRequestOf,
  newEmployee,
  newProject,
  rateFor,
  read,
  requestVersion,
  setUp,
  stepsOf,
  submittedEntry,
  withTimesheetSpec,
  type GrantOverrides,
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
  proveRecentSignIn: () => Promise<void> = SIGNED_IN_RECENTLY,
) => {
  h.as(user, role);
  return h.entries.decide(
    { decision, items, ...(comment === undefined ? {} : { comment }) },
    proveRecentSignIn,
  );
};

/** Both stages approved: the head, then the project's PM (U.pm unless given). */
async function approveBoth(
  requestId: string,
  pm: string = h.U.pm,
  pmRole: 'pmo' | 'operations_officer' = 'pmo',
) {
  await act(h, h.U.head, 'operations_officer', requestId, 'approve');
  await act(h, pm, pmRole, requestId, 'approve');
}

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
      lineManagerUserId: h.U.head,
      projectManagerUserId: h.U.pm,
      projectId: project,
      hours: '8.00',
      billable: true,
    });
  });

  it('escalates stage 2 to operations_head when the department head is the Project Manager', async () => {
    const emp = await h.newStaff('operations_officer', h.dept.b);
    const p = await newProject(h, { pm: h.U.headPm, members: [emp], status: 'active' });
    await rateFor(h, emp, '2026-01-01', '800');
    const { id, requestId } = await submittedEntry(h, emp, 'operations_officer', p);
    expect(await stepsOf(h, requestId)).toEqual([
      { kind: 'department_head', roleKey: null, userId: h.U.headPm },
      { kind: 'fact_user', roleKey: 'operations_head', userId: null },
    ]);

    await act(h, h.U.headPm, 'pmo', requestId, 'approve');
    expect(await entryRow(h, id)).toMatchObject({
      status: 'line_manager_approved',
      lineManagerApprovedBy: h.U.headPm,
      approvedBy: null,
    });

    await act(h, h.U.ops, 'operations_head', requestId, 'approve');
    const approved = await entryRow(h, id);
    expect(approved).toMatchObject({
      status: 'approved',
      lineManagerApprovedBy: h.U.headPm,
      approvedBy: h.U.ops,
    });
    expect(approved.approvedBy).not.toBe(approved.lineManagerApprovedBy);
  });

  it('escalates stage 2 to operations_head when the submitter is the Project Manager', async () => {
    const { requestId } = await submittedEntry(h, h.U.pm, 'pmo', project);
    expect(await stepsOf(h, requestId)).toEqual([
      { kind: 'department_head', roleKey: null, userId: h.U.head },
      { kind: 'fact_user', roleKey: 'operations_head', userId: null },
    ]);
  });
});

describe('submit rechecks the project team (US-210)', () => {
  it('refuses to submit a draft once its author has left the team, and submits nothing', async () => {
    const p = await newProject(h, { pm: h.U.pm, members: [], status: 'active' });
    const emp = await newEmployee(h, p);
    h.as(emp, 'operations_officer');
    const draft = await h.entries.create(entryBody(p), randomUUID());
    await read(h, (tx) =>
      tx.execute(
        sql`DELETE FROM app.project_team_members WHERE project_id = ${p} AND user_id = ${emp}`,
      ),
    );
    const error = await httpErrorOf(
      h.entries.submit([{ id: draft.id, expectedVersion: draft.version }], randomUUID()),
    );
    expect(error.getStatus()).toBe(403);
    expect(bodyOf(error).message).toContain('project team');
    expect(await entryRow(h, draft.id)).toMatchObject({
      status: 'draft',
      approvalRequestId: null,
      version: draft.version,
    });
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
    const pm = await h.newStaff('pmo', h.dept.eng);
    const p = await newProject(h, { pm, members: [], status: 'active' });
    await rateFor(h, pm, '2026-01-01', '800');
    const { id, requestId } = await submittedEntry(h, pm, 'pmo', p, { workDate: '2026-11-03' });
    await act(h, h.U.head, 'operations_officer', requestId, 'approve');
    await act(h, h.U.ops, 'operations_head', requestId, 'approve');
    expect(await entryRow(h, id)).toMatchObject({ status: 'approved', approvedBy: h.U.ops });
  });
});

describe('the subject acts on the stage it is told about (D-P5-11)', () => {
  const lineManager = TIMESHEET_ENTRY_WORKFLOW_SPEC.steps[0]!;
  const projectManager = TIMESHEET_ENTRY_WORKFLOW_SPEC.steps[1]!;
  const spec = (steps: WorkflowSpec['steps']): WorkflowSpec => ({
    ...TIMESHEET_ENTRY_WORKFLOW_SPEC,
    steps,
  });

  it('records the line manager only on the line_manager step, not on an earlier step', async () => {
    const emp = await newEmployee(h, project, { hourly: '500' });
    const { id, requestId } = await withTimesheetSpec(
      h,
      spec([
        { id: 'mgmt_check', kind: 'role', role: 'management', reason: 'Extra check' },
        lineManager,
        projectManager,
      ]),
      () => submittedEntry(h, emp, 'operations_officer', project),
    );
    await act(h, h.U.mgmt, 'management', requestId, 'approve');
    expect(await entryRow(h, id)).toMatchObject({
      status: 'submitted',
      lineManagerApprovedBy: null,
    });
    await act(h, h.U.head, 'operations_officer', requestId, 'approve');
    expect(await entryRow(h, id)).toMatchObject({
      status: 'line_manager_approved',
      lineManagerApprovedBy: h.U.head,
    });
    await act(h, h.U.pm, 'pmo', requestId, 'approve');
    expect(await entryRow(h, id)).toMatchObject({ status: 'approved', approvedBy: h.U.pm });
  });

  it('refuses a final approval whose step is not project_manager, and records no approver', async () => {
    const emp = await newEmployee(h, project, { hourly: '500' });
    const { id, requestId } = await withTimesheetSpec(
      h,
      spec([
        lineManager,
        projectManager,
        { id: 'final_check', kind: 'role', role: 'management', reason: 'Extra check' },
      ]),
      () => submittedEntry(h, emp, 'operations_officer', project),
    );
    await approveBoth(requestId);
    expect((await entryRow(h, id)).status).toBe('line_manager_approved');
    const version = await requestVersion(h, requestId);
    const error = await httpErrorOf(act(h, h.U.mgmt, 'management', requestId, 'approve'));
    expect(error.getStatus()).toBe(409);
    expect(bodyOf(error).message).toContain('project_manager');
    expect(await entryRow(h, id)).toMatchObject({
      status: 'line_manager_approved',
      approvedBy: null,
      frozenCostRate: null,
    });
    expect(await requestVersion(h, requestId)).toBe(version);
  });
});

describe('final approval freezes the rate (D-P5-07)', () => {
  it('freezes cost and billable figures, and a later rate change does not touch them', async () => {
    const emp = await newEmployee(h, project, { hourly: '500', billable: '1250' });
    const { id, requestId } = await submittedEntry(h, emp, 'operations_officer', project);
    await approveBoth(requestId);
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
    await rateFor(h, emp, '2026-11-01', '700', '1500');
    h.as(h.U.fin, 'finance');
    expect(rateInForce(await h.rates.list(emp), '2026-11-02')?.hourlyRate).toBe('700.000000');
    expect(await entryRow(h, id)).toMatchObject({
      frozenCostRate: '500.000000',
      computedCost: '4000.00',
      frozenBillableRate: '1250.000000',
      computedBillableAmount: '10000.00',
      costRateId: approved.costRateId,
    });
  });

  it('keeps the frozen cost currency in the DTO when a backdated rate in another currency is added', async () => {
    const emp = await newEmployee(h, project, { hourly: '500' });
    const { id, requestId } = await submittedEntry(h, emp, 'operations_officer', project);
    await approveBoth(requestId);
    h.as(h.U.fin, 'finance');
    expect((await h.entries.get(id)).costCurrency).toBe('NPR');

    await rateFor(h, emp, '2026-11-01', '9', null, 'USD');
    h.as(h.U.fin, 'finance');
    expect(rateInForce(await h.rates.list(emp), '2026-11-02')?.currency).toBe('USD');
    const dto = await h.entries.get(id);
    expect(TimesheetEntryDtoSchema.parse(dto)).toEqual(dto);
    expect(dto).toMatchObject({
      costCurrency: 'NPR',
      frozenCostRate: '500.000000',
      computedCost: '4000.00',
    });
  });

  it('rounds the frozen amounts exactly as Postgres does, past 20 significant digits', async () => {
    // 23.99 * 999999999999.262401 = 23989999999982.30499999 exactly: round(_, 2) is .30. At decimal.js's default
    // 20 significant digits the product first rounds to ...82.305 and then to .31, which the guard refuses.
    const rate = '999999999999.262401';
    const emp = await newEmployee(h, project, { hourly: rate, billable: rate });
    const { id, requestId } = await submittedEntry(h, emp, 'operations_officer', project, {
      quantity: '23.99',
    });
    await approveBoth(requestId);
    expect(await entryRow(h, id)).toMatchObject({
      status: 'approved',
      hours: '23.99',
      computedCost: '23989999999982.30',
      computedBillableAmount: '23989999999982.30',
    });
  });

  it('answers a clean 409 when no rate is in force, and the decision rolls back', async () => {
    const emp = await newEmployee(h, project);
    const { id, requestId } = await submittedEntry(h, emp, 'operations_officer', project);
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

describe('bulk decisions need a recent sign-in where the inbox does (K7)', () => {
  it('refuses a Founder step without the proof, per item, and decides it with the proof', async () => {
    // The headless department's line manager step falls back to the Founder.
    const founderStage1 = withTimesheetSpec(
      h,
      {
        ...TIMESHEET_ENTRY_WORKFLOW_SPEC,
        steps: [
          { ...TIMESHEET_ENTRY_WORKFLOW_SPEC.steps[0]!, fallbackRoles: ['founder'] },
          TIMESHEET_ENTRY_WORKFLOW_SPEC.steps[1]!,
        ],
      },
      () => submittedEntry(h, h.U.mgrSelf, 'management', project),
    );
    const { id, requestId } = await founderStage1;
    expect((await stepsOf(h, requestId))[0]).toEqual({
      kind: 'department_head',
      roleKey: 'founder',
      userId: null,
    });
    const version = await requestVersion(h, requestId);
    let asked = 0;
    const stale = () => {
      asked += 1;
      return Promise.reject(new StepUpRequiredException(300));
    };
    const refused = await bulk(
      h.U.admin,
      'founder',
      'approve',
      [{ approvalRequestId: requestId, expectedVersion: version }],
      undefined,
      stale,
    );
    expect(BulkTimesheetDecisionResultSchema.parse(refused)).toEqual(refused);
    expect(refused.results).toEqual([
      {
        approvalRequestId: requestId,
        outcome: 'refused',
        message: 'Sign in again to approve this step',
      },
    ]);
    expect(asked).toBe(1);
    expect((await entryRow(h, id)).status).toBe('submitted');
    expect(await requestVersion(h, requestId)).toBe(version);

    const done = await bulk(h.U.admin, 'founder', 'approve', [
      { approvalRequestId: requestId, expectedVersion: version },
    ]);
    expect(done.results).toEqual([{ approvalRequestId: requestId, outcome: 'done' }]);
    expect(await entryRow(h, id)).toMatchObject({
      status: 'line_manager_approved',
      lineManagerApprovedBy: h.U.admin,
    });
  });

  it('does not ask for the proof on a step that is not the Founder', async () => {
    const { id, requestId } = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    const result = await bulk(
      h.U.head,
      'operations_officer',
      'approve',
      [{ approvalRequestId: requestId, expectedVersion: await requestVersion(h, requestId) }],
      undefined,
      () => Promise.reject(new StepUpRequiredException(300)),
    );
    expect(result.results).toEqual([{ approvalRequestId: requestId, outcome: 'done' }]);
    expect((await entryRow(h, id)).status).toBe('line_manager_approved');
  });

  it('replays a resent batch as done, without asking for the proof again', async () => {
    const { id, requestId } = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    const items = [
      { approvalRequestId: requestId, expectedVersion: await requestVersion(h, requestId) },
    ];
    const first = await bulk(h.U.head, 'operations_officer', 'approve', items);
    expect(first.results).toEqual([{ approvalRequestId: requestId, outcome: 'done' }]);
    const version = await requestVersion(h, requestId);

    let asked = 0;
    const again = await bulk(h.U.head, 'operations_officer', 'approve', items, undefined, () => {
      asked += 1;
      return Promise.reject(new StepUpRequiredException(300));
    });
    expect(again.results).toEqual([{ approvalRequestId: requestId, outcome: 'done' }]);
    expect(asked).toBe(0);
    expect(await requestVersion(h, requestId)).toBe(version);
    expect((await entryRow(h, id)).status).toBe('line_manager_approved');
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
  it('hides cost fields from a caller without timesheet.cost.read, and shows them to Finance', async () => {
    const emp = await newEmployee(h, project, { hourly: '700', billable: '1500' });
    const { id, requestId } = await submittedEntry(h, emp, 'operations_officer', project, {
      billable: false,
    });
    await approveBoth(requestId);

    for (const [user, role] of [
      [emp, 'operations_officer'],
      [h.U.ops, 'operations_head'],
    ] as const) {
      h.as(user, role);
      const dto = await h.entries.get(id);
      expect(TimesheetEntryDtoSchema.parse(dto)).toEqual(dto);
      for (const key of [
        'costCurrency',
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
    expect(finView).toMatchObject({
      costCurrency: 'NPR',
      frozenCostRate: '700.000000',
      computedCost: '5600.00',
      frozenBillableRate: '1500.000000',
      computedBillableAmount: '0.00',
    });
  });
});

describe('labour rollup (US-211)', () => {
  /** A project managed by an operations officer (no project.cost.read), with one approved and one pending entry. */
  async function rollupProject(rate: { hourly: string; billable?: string | null }) {
    const pm = await h.newStaff('operations_officer', h.dept.b);
    const p = await newProject(h, { pm, members: [], status: 'active' });
    const emp = await newEmployee(h, p, rate);
    const approved = await submittedEntry(h, emp, 'operations_officer', p, {
      workDate: '2026-11-04',
      quantity: '2',
    });
    await approveBoth(approved.requestId, pm, 'operations_officer');
    await submittedEntry(h, emp, 'operations_officer', p, { quantity: '3', billable: false });
    return { p, pm, emp };
  }

  it('gives Finance hours, cost and budget; the PM hours only; anyone else 403', async () => {
    const { p, pm, emp } = await rollupProject({ hourly: '700', billable: '1500' });

    h.as(h.U.fin, 'finance');
    const finRollup = await h.entries.rollup(p);
    expect(ProjectLabourRollupDtoSchema.parse(finRollup)).toEqual(finRollup);
    expect(finRollup).toEqual({
      projectId: p,
      approvedHours: '2.00',
      billableHours: '2.00',
      nonBillableHours: '0.00',
      unpricedBillableHours: '0.00',
      pendingHours: '3.00',
      currencies: [
        {
          currency: 'NPR',
          labourCost: '1400.00',
          billableAmount: '3000.00',
          unpricedBillableHours: '0.00',
        },
      ],
      budget: { budgetTotal: '250000.00', budgetCurrency: 'NPR' },
    });

    h.as(pm, 'operations_officer');
    const pmView = await h.entries.rollup(p);
    expect(ProjectLabourRollupDtoSchema.parse(pmView)).toEqual(pmView);
    // No unpriced hours either: they would tell whose rate card has no billable rate.
    expect(pmView).toEqual({
      projectId: p,
      approvedHours: '2.00',
      billableHours: '2.00',
      nonBillableHours: '0.00',
      pendingHours: '3.00',
      budget: {},
    });
    expect(pmView).not.toHaveProperty('unpricedBillableHours');

    // Neither the PM nor a cost reader: an employee on the team, and one off it.
    for (const user of [emp, h.U.emp2]) {
      h.as(user, 'operations_officer');
      expect((await httpErrorOf(h.entries.rollup(p))).getStatus()).toBe(403);
    }
  });

  it('counts approved billable hours with no billable rate as unpriced, not as zero revenue', async () => {
    const { p } = await rollupProject({ hourly: '700', billable: null });
    h.as(h.U.fin, 'finance');
    const rollup = await h.entries.rollup(p);
    expect(ProjectLabourRollupDtoSchema.parse(rollup)).toEqual(rollup);
    expect(rollup).toMatchObject({
      billableHours: '2.00',
      unpricedBillableHours: '2.00',
      currencies: [
        {
          currency: 'NPR',
          labourCost: '1400.00',
          billableAmount: '0.00',
          unpricedBillableHours: '2.00',
        },
      ],
    });
  });

  it('shows the budget only to a caller whose project.budget.read reaches the project', async () => {
    const { p, pm } = await rollupProject({ hourly: '700', billable: '1500' });
    const asFinance = async (grants: GrantOverrides) => {
      h.as(h.U.fin, 'finance', grants);
      return h.entries.rollup(p);
    };
    // Cost without the budget grant: cost figures, no budget.
    const noBudget = await asFinance({ 'project.budget.read': null });
    expect(noBudget.currencies).toHaveLength(1);
    expect(noBudget.budget).toEqual({});
    // The budget grant at `own` reaches only a project the caller manages.
    expect((await asFinance({ 'project.budget.read': 'own' })).budget).toEqual({});
    h.as(pm, 'operations_officer', { 'project.budget.read': 'own' });
    const pmView = await h.entries.rollup(p);
    expect(pmView.budget).toEqual({ budgetTotal: '250000.00', budgetCurrency: 'NPR' });
    expect(pmView).not.toHaveProperty('currencies');
  });

  it('reads the rollup in one statement, so its figures come from one snapshot', async () => {
    const { p } = await rollupProject({ hourly: '700', billable: '1500' });
    const select = vi.spyOn(h.db, 'select');
    const execute = vi.spyOn(h.db, 'execute');
    try {
      h.as(h.U.fin, 'finance');
      await h.entries.rollup(p);
      expect(select).not.toHaveBeenCalled();
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      select.mockRestore();
      execute.mockRestore();
    }
  });
});
