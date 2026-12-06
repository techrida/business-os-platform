// A rejected budget version reopened by a line edit (budget-writes.ts replaceBudgetLines), and the budget and
// approval constraints mapped to the API's codes (pg-errors.ts), against a migrated database: the real BudgetsService,
// ApprovalsService on PROJECT_BUDGET_WORKFLOW_SPEC, ProjectBudgetSubject and the 0224 triggers. Faked as in
// budgets.integration.test.ts: the request context, notify and the role directory. Setup: test/projects.fixture.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  ProjectBudgetDtoSchema,
  type ProjectBudgetDraft,
  type ProjectBudgetDto,
  type RoleKey,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PROJECT_BUDGET_DOCUMENT_TYPE,
  PROJECT_BUDGET_WORKFLOW_SPEC,
} from '../access-settings/access-catalogue';
import { ApprovalsService } from '../approvals/requests.service';
import { BudgetsService } from './budgets.service';
import { mapProjectDbError, projectPgError } from './pg-errors';
import { ProjectBudgetSubject } from './project-budget.subject';
import { createProjectsFixture, type ProjectsFixture } from './test/projects.fixture';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let f: ProjectsFixture;
let approvals: ApprovalsService;
let service: BudgetsService;

const roles: Partial<Record<RoleKey, string[]>> = {};
const directory = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};
let tokenRoles: RoleKey[] = [];
const approvalsCaller = {
  current: () => {
    const c = f.caller.current();
    return { ...c, principal: { ...c.principal, roles: tokenRoles } };
  },
};
const approvalsNotify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 6 });
  f = await createProjectsFixture({ db: drizzle({ client: appPool }), ownerPool });
  await f.publishWorkflow(
    PROJECT_BUDGET_DOCUMENT_TYPE,
    'Project budget',
    PROJECT_BUDGET_WORKFLOW_SPEC,
  );
  roles.management = [f.users.management, f.users.pm];
  roles.founder = [f.users.founder];
  approvals = new ApprovalsService(
    f.db,
    f.audit,
    approvalsNotify,
    directory,
    approvalsCaller,
    () => new Date(),
  );
  approvals.registerSubject(new ProjectBudgetSubject(f.lifecycle, f.audit));
  service = new BudgetsService(f.db, f.audit, f.caller, approvals);
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  f.as('pm');
});

/** The HTTP status and body code a call failed with. */
async function refusal(p: Promise<unknown>): Promise<{ status: number; code: unknown }> {
  try {
    await p;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: unknown };
      return { status: error.getStatus(), code: typeof body === 'object' ? body.code : body };
    }
    throw error;
  }
  throw new Error('expected a refusal, but the call succeeded');
}

/** What mapProjectDbError makes of `err`: the HTTP status and code, or the very error when it rethrows it. */
function mapped(err: unknown): unknown {
  try {
    mapProjectDbError(err);
  } catch (thrown) {
    if (thrown instanceof HttpException) {
      const body = thrown.getResponse() as { code?: unknown };
      return { status: thrown.getStatus(), code: body.code };
    }
    return thrown;
  }
  throw new Error('mapProjectDbError returned');
}

function nprDraft(...amounts: string[]): ProjectBudgetDraft {
  const lines = amounts.map((amount, i) => ({
    category: 'labour' as const,
    description: `Work package ${i + 1}`,
    amount,
    nprEquivalent: amount,
  }));
  const total = amounts.reduce((s, a) => s + Math.round(Number(a) * 100), 0);
  const text = `${Math.floor(total / 100)}.${String(total % 100).padStart(2, '0')}`;
  return { currency: 'NPR', lines, total: text, totalNpr: text };
}

const dto = (d: ProjectBudgetDto) => ProjectBudgetDtoSchema.parse(d);

async function budgetRow(budgetId: string) {
  const { rows } = await ownerPool.query<{
    status: string;
    approval_request_id: string | null;
    rejected_at: Date | null;
    submitted_at: Date | null;
    submitted_by: string | null;
    superseded_by_budget_id: string | null;
  }>(
    `SELECT status, approval_request_id, rejected_at, submitted_at, submitted_by, superseded_by_budget_id
       FROM app.project_budgets WHERE id = $1`,
    [budgetId],
  );
  const row = rows[0];
  if (row === undefined) throw new Error(`no budget ${budgetId}`);
  return row;
}

/** Management decides the request the budget names now (not the latest by time: a reopened budget has two). */
async function decide(budgetId: string, action: 'approve' | 'reject') {
  const requestId = (await budgetRow(budgetId)).approval_request_id;
  if (requestId === null) throw new Error(`budget ${budgetId} names no request`);
  const { rows } = await ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  f.as('management');
  tokenRoles = ['management'];
  try {
    await approvals.act(
      requestId,
      {
        action,
        expectedVersion: rows[0]?.version ?? 0,
        ...(action === 'approve' ? {} : { comment: 'The figures are wrong' }),
      },
      randomUUID(),
    );
  } finally {
    f.as('pm');
  }
  return requestId;
}

async function budgetActions(budgetId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    `SELECT action FROM audit.audit_events
      WHERE entity_id = $1 AND action LIKE 'project_budget.%' ORDER BY occurred_at, id`,
    [budgetId],
  );
  return rows.map((r) => r.action);
}

/** Submits `budget` as the PM and has Management reject it; the rejected version and its request. */
async function submitAndReject(budget: ProjectBudgetDto) {
  await service.submit(budget.id, { expectedVersion: budget.version }, randomUUID());
  const requestId = await decide(budget.id, 'reject');
  const rejected = dto(await service.get(budget.id));
  expect(rejected.status).toBe('rejected');
  return { rejected, requestId };
}

describe('a rejected budget is reopened by a line edit', () => {
  it('a rejected baseline is edited, resubmitted and approved, and the project can then activate', async () => {
    const { projectId } = await f.seedProject('planned');
    const draft = dto(
      await service.create(projectId, { kind: 'baseline', budget: nprDraft('1000.00') }),
    );
    const { rejected, requestId } = await submitAndReject(draft);
    expect(
      await refusal(
        f.lifecycle.activate(projectId, {
          expectedVersion: (await f.readProject(projectId)).version,
        }),
      ),
    ).toMatchObject({ status: 409, code: 'project_budget_not_approved' });

    const edited = dto(
      await service.update(rejected.id, {
        expectedVersion: rejected.version,
        budget: nprDraft('800.00', '150.00'),
      }),
    );
    expect(edited).toMatchObject({
      id: draft.id,
      kind: 'baseline',
      revisionNo: 0,
      status: 'draft',
      total: '950.00',
      approvalRequestId: null,
    });
    expect(await budgetRow(draft.id)).toMatchObject({
      status: 'draft',
      rejected_at: null,
      submitted_at: null,
      submitted_by: null,
      approval_request_id: null,
    });
    const actions = await budgetActions(draft.id);
    expect(actions.slice(-2)).toEqual(['project_budget.reopened', 'project_budget.updated']);

    await service.submit(draft.id, { expectedVersion: edited.version }, randomUUID());
    const secondRequestId = await decide(draft.id, 'approve');
    expect(secondRequestId).not.toBe(requestId);
    const approved = dto(await service.get(draft.id));
    expect(approved).toMatchObject({ status: 'approved', approvalRequestId: secondRequestId });

    const project = await f.readProject(projectId);
    expect(project.baselineBudgetApprovedAt).not.toBeNull();
    const active = await f.lifecycle.activate(projectId, { expectedVersion: project.version });
    expect(active.status).toBe('active');
  });

  it('a rejected revision is edited, resubmitted and approved, superseding the baseline', async () => {
    const { projectId } = await f.seedProject('planned');
    const baseline = dto(
      await service.create(projectId, { kind: 'baseline', budget: nprDraft('1000.00') }),
    );
    await service.submit(baseline.id, { expectedVersion: baseline.version }, randomUUID());
    await decide(baseline.id, 'approve');

    const revision = dto(
      await service.create(projectId, {
        kind: 'revision',
        budget: nprDraft('1500.00'),
        reason: 'Customer added a module',
      }),
    );
    const { rejected } = await submitAndReject(revision);
    expect((await budgetRow(baseline.id)).status).toBe('approved');

    const edited = dto(
      await service.update(rejected.id, {
        expectedVersion: rejected.version,
        budget: nprDraft('1200.00'),
      }),
    );
    expect(edited).toMatchObject({
      revisionNo: 1,
      status: 'draft',
      total: '1200.00',
      varianceNpr: '200.00',
    });
    await service.submit(revision.id, { expectedVersion: edited.version }, randomUUID());
    await decide(revision.id, 'approve');

    expect((await budgetRow(revision.id)).status).toBe('approved');
    expect(await budgetRow(baseline.id)).toMatchObject({
      status: 'superseded',
      superseded_by_budget_id: revision.id,
    });
  });

  it('a stale expectedVersion on a rejected budget is refused and leaves it rejected', async () => {
    const { projectId } = await f.seedProject('planned');
    const draft = dto(
      await service.create(projectId, { kind: 'baseline', budget: nprDraft('10.00') }),
    );
    const { rejected } = await submitAndReject(draft);
    expect(
      await refusal(
        service.update(rejected.id, {
          expectedVersion: rejected.version - 1,
          budget: nprDraft('11.00'),
        }),
      ),
    ).toMatchObject({ status: 409 });
    expect((await budgetRow(draft.id)).status).toBe('rejected');
  });

  it('an approved budget still refuses edits', async () => {
    const { projectId } = await f.seedProject('planned');
    const draft = dto(
      await service.create(projectId, { kind: 'baseline', budget: nprDraft('10.00') }),
    );
    await service.submit(draft.id, { expectedVersion: draft.version }, randomUUID());
    await decide(draft.id, 'approve');
    const approved = dto(await service.get(draft.id));
    expect(
      await refusal(
        service.update(draft.id, { expectedVersion: approved.version, budget: nprDraft('1.00') }),
      ),
    ).toMatchObject({ status: 409, code: 'budget_not_editable' });
  });
});

describe('budget and approval constraints answered as API codes', () => {
  it('a lines-sum mismatch committed past the API is mapped to 422 budget_lines_mismatch', async () => {
    const { projectId } = await f.seedProject('planned');
    const draft = dto(
      await service.create(projectId, { kind: 'baseline', budget: nprDraft('100.00') }),
    );
    // Deferred: the sum is checked at COMMIT, so the error comes from the commit of this transaction.
    const failure = await f
      .systemTx((tx) =>
        tx.execute(
          sql`UPDATE app.project_budget_lines SET amount = amount + 1, npr_equiv = npr_equiv + 1
               WHERE budget_id = ${draft.id}`,
        ),
      )
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(projectPgError(failure)).toEqual({
      code: '23514',
      constraint: 'project_budget_lines_sum_check',
    });
    expect(mapped(failure)).toEqual({ status: 422, code: 'budget_lines_mismatch' });
  });

  const cases: [string, number, string][] = [
    ['project_budgets_supersede_check', 409, 'budget_out_of_date'],
    ['project_budgets_replacement_check', 409, 'budget_out_of_date'],
    ['project_budgets_approval_check', 409, 'budget_approval_mismatch'],
    ['project_budgets_approval_amount_check', 409, 'budget_approval_mismatch'],
    ['project_budget_lines_sum_check', 422, 'budget_lines_mismatch'],
    ['project_budget_lines_npr_check', 422, 'budget_lines_mismatch'],
    ['project_budget_lines_budget_missing_check', 409, 'budget_not_found'],
    ['approval_requests_project_cancellation_immutable_check', 409, 'approval_decided'],
    ['approval_requests_project_budget_immutable_check', 409, 'approval_decided'],
    ['approval_requests_uat_waiver_immutable_check', 409, 'approval_decided'],
  ];

  it.each(cases)('maps check_violation %s to %i %s', (constraint, status, code) => {
    expect(mapped({ code: '23514', constraint })).toEqual({ status, code });
    // As drizzle wraps it.
    expect(mapped(new Error('query failed', { cause: { code: '23514', constraint } }))).toEqual({
      status,
      code,
    });
  });

  it('rethrows the same names under another SQLSTATE unchanged', () => {
    const err = { code: '23505', constraint: 'project_budget_lines_sum_check' };
    expect(mapped(err)).toBe(err);
  });
});
