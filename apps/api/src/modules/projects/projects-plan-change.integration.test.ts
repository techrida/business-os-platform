// ProjectsLifecycleService.applyApprovedCrPlanAndBudgetRevision (P5-U3 DESIGN X5, X6, B6) and the X7 cancellation
// notice against a migrated database: the real lifecycle service, the real ApprovalsService on the published
// PROJECT_BUDGET_WORKFLOW_SPEC and PROJECT_CANCELLATION_WORKFLOW_SPEC (wired by the fixture), the budget writes,
// AuditService and the 0224/0226 triggers. Faked: the request context (caller), notify and the role directory.
// The in-tx method runs in a fixture project transaction as the system, standing in for U6's CR approval.
// Setup: test/projects.fixture.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { type ProjectBudgetDraft } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  PROJECT_BUDGET_DOCUMENT_TYPE,
  PROJECT_BUDGET_WORKFLOW_SPEC,
  PROJECT_CANCELLATION_DOCUMENT_TYPE,
} from '../access-settings/access-catalogue';
import { ProjectBudgetSubject } from './project-budget.subject';
import type { CrPlanAndBudgetRevisionInput } from './projects-lifecycle.service';
import { createProjectsFixture, type ProjectsFixture } from './test/projects.fixture';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let f: ProjectsFixture;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 6 });
  f = await createProjectsFixture({ db: drizzle({ client: appPool }), ownerPool });
  // First: the fixture's seedApprovedBaseline would otherwise make an empty project_budget workflow on first use.
  await f.publishWorkflow(
    PROJECT_BUDGET_DOCUMENT_TYPE,
    'Project budget',
    PROJECT_BUDGET_WORKFLOW_SPEC,
  );
  // The fixture's engine knows only the cancellation subject; the module registers both.
  f.approvals.registerSubject(new ProjectBudgetSubject(f.lifecycle, f.audit));
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  f.as('pm');
  f.notify.notifyUser.mockClear();
});

/** The HTTP status, body code and reason a call failed with. */
async function refusal(
  p: Promise<unknown>,
): Promise<{ status: number; code: unknown; reason: unknown }> {
  try {
    await p;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: unknown; reason?: unknown };
      return {
        status: error.getStatus(),
        code: typeof body === 'object' ? body.code : body,
        reason: typeof body === 'object' ? body.reason : undefined,
      };
    }
    throw error;
  }
  throw new Error('expected a refusal, but the call succeeded');
}

/** An NPR revision of 1,250.00 in two labour lines. */
const revision: ProjectBudgetDraft = {
  currency: 'NPR',
  lines: [
    { category: 'labour', description: 'Engineering', amount: '1000.00', nprEquivalent: '1000.00' },
    { category: 'labour', description: 'Extra screens', amount: '250.00', nprEquivalent: '250.00' },
  ],
  total: '1250.00',
  totalNpr: '1250.00',
};

/**
 * An active project (approved baseline) planned from 2026-12-01 to 2027-01-31: the PM sets the dates through
 * updatePlan while it is Planned (the only way after creation), then it is activated like seedProject('active').
 */
async function activeProjectWithPlan(): Promise<string> {
  const { projectId } = await f.seedProject('planned');
  f.as('pm');
  const v = async () => (await f.readProject(projectId)).version;
  await f.lifecycle.updatePlan(projectId, {
    expectedVersion: await v(),
    plannedStart: '2026-12-01',
    plannedEnd: '2027-01-31',
  });
  await f.seedApprovedBaseline(projectId);
  await f.projectTx((tx) =>
    f.lifecycle.recordBaselineApproved(tx, f.scope, { projectId, at: new Date() }),
  );
  await f.lifecycle.activate(projectId, { expectedVersion: await v() });
  return projectId;
}

/** U6's CR approval: the in-tx method in its own project transaction. */
function applyCr(
  projectId: string,
  changeRequestId: string,
  extra: Partial<CrPlanAndBudgetRevisionInput> = {},
) {
  return f.projectTx((tx, actor) =>
    f.lifecycle.applyApprovedCrPlanAndBudgetRevision(tx, f.scope, actor, {
      projectId,
      changeRequestId,
      reason: 'CR: two more screens',
      submittedByUserId: f.users.pm,
      ...extra,
    }),
  );
}

interface BudgetRow {
  id: string;
  kind: string;
  revision_no: number;
  status: string;
  approval_request_id: string | null;
  reason: string | null;
}

async function budgetsOf(projectId: string): Promise<BudgetRow[]> {
  const { rows } = await ownerPool.query<BudgetRow>(
    `SELECT id, kind, revision_no, status, approval_request_id, reason
       FROM app.project_budgets WHERE project_id = $1 ORDER BY revision_no`,
    [projectId],
  );
  return rows;
}

async function auditOf(projectId: string): Promise<{ action: string; meta: unknown }[]> {
  const { rows } = await ownerPool.query<{ action: string; meta: unknown }>(
    'SELECT action, meta FROM audit.audit_events WHERE entity_id = $1 ORDER BY occurred_at, id',
    [projectId],
  );
  return rows;
}

describe('applyApprovedCrPlanAndBudgetRevision', () => {
  it('bumps plan_version, shifts planned_end and SUBMITS (not approves) a budget revision', async () => {
    const projectId = await activeProjectWithPlan();
    const before = await f.readProject(projectId);
    const changeRequestId = randomUUID();
    const result = await applyCr(projectId, changeRequestId, {
      plannedEndDeltaDays: 14,
      budget: revision,
    });

    const after = await f.readProject(projectId);
    expect({ planVersion: after.planVersion, plannedEnd: after.plannedEnd }).toEqual({
      planVersion: before.planVersion + 1,
      plannedEnd: '2027-02-14',
    });
    expect(result).toMatchObject({ planVersion: before.planVersion + 1, plannedEnd: '2027-02-14' });

    const budgets = await budgetsOf(projectId);
    const rev = budgets.find((b) => b.kind === 'revision');
    expect(rev).toMatchObject({
      id: result.budgetId,
      revision_no: 1,
      status: 'pending_approval',
      approval_request_id: result.approvalRequestId,
      reason: 'CR: two more screens',
    });
    expect(budgets.filter((b) => b.status === 'approved').map((b) => b.kind)).toEqual(['baseline']);
    const { rows: requests } = await ownerPool.query<{ status: string; document_type: string }>(
      'SELECT status, document_type FROM app.approval_requests WHERE id = $1',
      [result.approvalRequestId],
    );
    expect(requests).toEqual([{ status: 'pending', document_type: PROJECT_BUDGET_DOCUMENT_TYPE }]);

    const revised = (await auditOf(projectId)).find((a) => a.action === 'project.plan_revised');
    expect(revised?.meta).toMatchObject({ changeRequestId, result });
  });

  it('a repeat for the same change request answers the first result, with no second bump or revision', async () => {
    const projectId = await activeProjectWithPlan();
    const before = await f.readProject(projectId);
    const changeRequestId = randomUUID();
    const input = { plannedEndDeltaDays: 7, budget: revision };
    const first = await applyCr(projectId, changeRequestId, input);
    const again = await applyCr(projectId, changeRequestId, input);
    expect(again).toEqual(first);

    const after = await f.readProject(projectId);
    expect({ planVersion: after.planVersion, plannedEnd: after.plannedEnd }).toEqual({
      planVersion: before.planVersion + 1,
      plannedEnd: '2027-02-07',
    });
    expect((await budgetsOf(projectId)).filter((b) => b.kind === 'revision')).toHaveLength(1);
    const actions = (await auditOf(projectId)).map((a) => a.action);
    expect(actions.filter((a) => a === 'project.plan_revised')).toHaveLength(1);
    expect(actions.filter((a) => a === 'project.plan_version_bumped')).toHaveLength(1);

    // Another change request is a new revision.
    const other = await applyCr(projectId, randomUUID());
    expect(other.planVersion).toBe(first.planVersion + 1);
  });

  it('refuses a cancelled project 409 invalid_transition, plan unchanged', async () => {
    const { projectId } = await f.seedProject('cancelled');
    const before = await f.readProject(projectId);
    expect(await refusal(applyCr(projectId, randomUUID(), { budget: revision }))).toMatchObject({
      status: 409,
      code: 'invalid_transition',
    });
    const after = await f.readProject(projectId);
    expect({ planVersion: after.planVersion, version: after.version }).toEqual({
      planVersion: before.planVersion,
      version: before.version,
    });
    expect((await budgetsOf(projectId)).filter((b) => b.kind === 'revision')).toHaveLength(0);
  });

  it('without a budget it only revises the plan and answers null ids', async () => {
    const projectId = await activeProjectWithPlan();
    const before = await f.readProject(projectId);
    const result = await applyCr(projectId, randomUUID());
    expect(result).toEqual({
      planVersion: before.planVersion + 1,
      plannedEnd: '2027-01-31',
      budgetId: null,
      approvalRequestId: null,
    });
    expect((await budgetsOf(projectId)).filter((b) => b.kind === 'revision')).toHaveLength(0);
  });
});

describe('X7 cancellation notice', () => {
  it('approving a cancellation sends the PM a bell notice linking the project', async () => {
    const { projectId } = await f.seedProject('active');
    const before = await f.readProject(projectId);
    await f.lifecycle.requestCancellation(
      projectId,
      { expectedVersion: before.version, reason: 'Customer withdrew' },
      randomUUID(),
    );
    const { rows } = await ownerPool.query<{ id: string; version: number }>(
      'SELECT id, version FROM app.approval_requests WHERE document_type = $1 AND document_id = $2',
      [PROJECT_CANCELLATION_DOCUMENT_TYPE, projectId],
    );
    const request = rows[0];
    if (request === undefined) throw new Error('no cancellation request');
    f.notify.notifyUser.mockClear();
    f.as('management');
    await f.approvals.act(
      request.id,
      { action: 'approve', expectedVersion: request.version },
      randomUUID(),
    );
    expect((await f.readProject(projectId)).status).toBe('cancelled');
    expect(f.notify.notifyUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: f.users.pm,
        link: `/projects/${projectId}`,
        dedupeKey: `project.cancelled:${projectId}`,
      }),
    );
  });
});
