// Integration tests of stage 1 of the timesheet route on the reporting line (P7 H08): version 2 of the route sends a
// submitted entry to the employee's line manager (H03: the functional manager with a login, else the head of the
// person's access department), and a request already open keeps the version it was submitted on. Setup in
// test/harness.ts; the harness stays on version 1, so each case here publishes version 2 with withTimesheetSpec. Run:
//   pnpm --filter @bos/api exec vitest run src/modules/timesheets/timesheet-reporting-line.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { employeeManagerAssignments, employees } from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import { TIMESHEET_ENTRY_WORKFLOW_SPEC_V2 } from '../access-settings/access-catalogue';
import {
  act,
  entryRow,
  latestRequestOf,
  newEmployee,
  newProject,
  rateFor,
  setUp,
  stepsOf,
  submittedEntry,
  withTimesheetSpec,
  type Harness,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const connect = (url: string) => {
  const pool = new Pool({ connectionString: url, max: 8 });
  return { pool, db: drizzle({ client: pool }), end: () => pool.end() };
};

let h: Harness;
/** Managed by U.pm, team U.emp. */
let project: string;

beforeAll(async () => {
  h = await setUp(connect);
  project = await newProject(h, { pm: h.U.pm, members: [h.U.emp], status: 'active' });
});

beforeEach(() => {
  h.resetRoles();
});

afterAll(async () => {
  await h?.done();
});

/** An employee row for `userId` (null: a person without a login); returns its id. */
async function employeeRow(userId: string | null): Promise<string> {
  const tag = randomUUID().slice(0, 8);
  const [row] = await withTx(h.db, h.scope, systemActor('test'), async (tx) =>
    tx
      .insert(employees)
      .values({
        tenantId: h.scope.tenantId,
        organizationId: h.scope.organizationId,
        employeeNo: `T-${tag}`,
        userId,
        legalName: `Person ${tag}`,
        status: 'active',
      })
      .returning({ id: employees.id }),
  );
  return row!.id;
}

async function assignManager(employeeId: string, managerEmployeeId: string): Promise<void> {
  await withTx(h.db, h.scope, systemActor('test'), async (tx) => {
    await tx.insert(employeeManagerAssignments).values({
      tenantId: h.scope.tenantId,
      organizationId: h.scope.organizationId,
      employeeId,
      managerEmployeeId,
      kind: 'functional',
      effectiveFrom: '2026-01-01',
      createdBy: h.U.admin,
    });
  });
}

const submitOnV2 = (userId: string, projectId: string) =>
  withTimesheetSpec(h, TIMESHEET_ENTRY_WORKFLOW_SPEC_V2, () =>
    submittedEntry(h, userId, 'operations_officer', projectId),
  );

describe('stage 1 on the reporting line (P7 H08)', () => {
  it('R1 with no manager assigned, stage 1 goes to the department head, as on version 1', async () => {
    const { id, requestId } = await submitOnV2(h.U.emp, project);
    expect(await stepsOf(h, requestId)).toEqual([
      { kind: 'fact_user', roleKey: null, userId: h.U.head },
      { kind: 'fact_user', roleKey: null, userId: h.U.pm },
    ]);
    const request = await latestRequestOf(h, id);
    expect(request.facts).toMatchObject({
      lineManagerUserId: h.U.head,
      departmentId: h.dept.eng,
    });
  });

  it('R2 with a manager assigned, stage 1 goes to that manager', async () => {
    const emp = await newEmployee(h, project, { hourly: '800' });
    const mgr = await h.newStaff('operations_officer', h.dept.b);
    await assignManager(await employeeRow(emp), await employeeRow(mgr));
    const { id, requestId } = await submitOnV2(emp, project);
    expect(await stepsOf(h, requestId)).toEqual([
      { kind: 'fact_user', roleKey: null, userId: mgr },
      { kind: 'fact_user', roleKey: null, userId: h.U.pm },
    ]);
    expect((await latestRequestOf(h, id)).facts).toMatchObject({ lineManagerUserId: mgr });
  });

  it('R3 when the requester is the department head and has no manager, stage 1 goes to the Operations Head', async () => {
    const p = await newProject(h, { pm: h.U.pm, members: [h.U.head], status: 'active' });
    await rateFor(h, h.U.head, '2026-01-01', '800');
    const { id, requestId } = await submitOnV2(h.U.head, p);
    const steps = await stepsOf(h, requestId);
    expect(steps[0]).toEqual({ kind: 'fact_user', roleKey: 'operations_head', userId: null });
    expect((await latestRequestOf(h, id)).facts).toMatchObject({ lineManagerUserId: null });
  });

  it('R4 a manager without a login is skipped and the department head takes stage 1', async () => {
    const emp = await newEmployee(h, project, { hourly: '800' });
    await assignManager(await employeeRow(emp), await employeeRow(null));
    const { requestId } = await submitOnV2(emp, project);
    expect((await stepsOf(h, requestId))[0]).toEqual({
      kind: 'fact_user',
      roleKey: null,
      userId: h.U.head,
    });
  });

  it('R5 a request submitted on version 1 keeps routing to the department head after version 2 is published', async () => {
    const emp = await newEmployee(h, project, { hourly: '800' });
    const { id, requestId } = await submittedEntry(h, emp, 'operations_officer', project);
    await withTimesheetSpec(h, TIMESHEET_ENTRY_WORKFLOW_SPEC_V2, async () => {
      expect((await stepsOf(h, requestId))[0]).toEqual({
        kind: 'department_head',
        roleKey: null,
        userId: h.U.head,
      });
      await act(h, h.U.head, 'operations_officer', requestId, 'approve');
    });
    expect((await entryRow(h, id)).status).toBe('line_manager_approved');
  });

  it("R6 the assigned manager's approval is recorded as the line manager's stage", async () => {
    const emp = await newEmployee(h, project, { hourly: '800' });
    const mgr = await h.newStaff('operations_officer', h.dept.b);
    await assignManager(await employeeRow(emp), await employeeRow(mgr));
    const { id, requestId } = await submitOnV2(emp, project);
    await act(h, mgr, 'operations_officer', requestId, 'approve');
    expect(await entryRow(h, id)).toMatchObject({
      status: 'line_manager_approved',
      lineManagerApprovedBy: mgr,
      approvedBy: null,
    });
  });
});
