// BudgetsService, the budget writes and ProjectBudgetSubject against a migrated database (P5-U3 DESIGN B1-B5): the real
// services, the real ApprovalsService on the published PROJECT_BUDGET_WORKFLOW_SPEC, AuditService and the 0224 budget
// triggers. Faked: the request context (caller), notify and the role directory (role -> fixture staff; the project's
// PM is also listed as Management so separation of duties, not a missing role, is what stops them approving).
// Setup: test/projects.fixture.ts.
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
import { SettingsService } from '../../platform/settings/settings.service';
import { ApprovalsService } from '../approvals/requests.service';
import { BudgetsService } from './budgets.service';
import { projectPgError } from './pg-errors';
import { ProjectBudgetSubject } from './project-budget.subject';
import { createProjectsFixture, type ProjectsFixture } from './test/projects.fixture';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let f: ProjectsFixture;
let approvals: ApprovalsService;
let subject: ProjectBudgetSubject;
let service: BudgetsService;

const roles: Partial<Record<RoleKey, string[]>> = {};
const directory = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};
/** The roles the approver's token carries (act() checks them, not only the directory): set by decide(). */
let tokenRoles: RoleKey[] = [];
/** The fixture's caller, with the token roles of the current approver. */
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
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 6 });
  f = await createProjectsFixture({ db: drizzle({ client: appPool }), ownerPool });
  // First: the fixture's seedApprovedBaseline would otherwise make an empty project_budget workflow on first use.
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
  subject = new ProjectBudgetSubject(f.lifecycle, f.audit);
  approvals.registerSubject(subject);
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

/** An NPR draft of these line amounts (labour lines). */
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

interface RequestRow {
  id: string;
  version: number;
  status: string;
  document_type: string;
  document_id: string;
  facts: Record<string, unknown>;
  sod_user_ids: string[];
}

async function requestOf(budgetId: string): Promise<RequestRow> {
  const { rows } = await ownerPool.query<RequestRow>(
    `SELECT id, version, status, document_type, document_id, facts, sod_user_ids
       FROM app.approval_requests WHERE document_id = $1 ORDER BY submitted_at DESC LIMIT 1`,
    [budgetId],
  );
  const row = rows[0];
  if (row === undefined) throw new Error(`no approval request for ${budgetId}`);
  return row;
}

async function budgetRow(budgetId: string) {
  const { rows } = await ownerPool.query<{
    status: string;
    approved_at: Date | null;
    superseded_by_budget_id: string | null;
    superseded_at: Date | null;
    approval_request_id: string | null;
  }>(
    `SELECT status, approved_at, superseded_by_budget_id, superseded_at, approval_request_id
       FROM app.project_budgets WHERE id = $1`,
    [budgetId],
  );
  return rows[0];
}

/** `person` decides the budget's open request. */
async function decide(
  budgetId: string,
  action: 'approve' | 'return' | 'reject',
  person: Parameters<ProjectsFixture['as']>[0] = 'management',
) {
  const request = await requestOf(budgetId);
  f.as(person);
  tokenRoles = person === 'founder' ? ['founder'] : ['management'];
  try {
    return await approvals.act(
      request.id,
      {
        action,
        expectedVersion: request.version,
        ...(action === 'approve' ? {} : { comment: 'Please rework the figures' }),
      },
      randomUUID(),
    );
  } finally {
    f.as('pm');
  }
}

/** A planned project with a draft baseline of `amounts`, created by the PM. */
async function plannedWithDraft(...amounts: string[]) {
  const { projectId } = await f.seedProject('planned');
  const budget = dto(
    await service.create(projectId, { kind: 'baseline', budget: nprDraft(...amounts) }),
  );
  return { projectId, budget };
}

/** A planned project whose baseline (created by the PM, submitted by the PM) Management approved. */
async function plannedWithApprovedBaseline(amount = '1000.00') {
  const { projectId, budget } = await plannedWithDraft(amount);
  await service.submit(budget.id, { expectedVersion: budget.version }, randomUUID());
  await decide(budget.id, 'approve');
  return { projectId, baselineId: budget.id };
}

describe('B1 drafts and totals', () => {
  it('creates the baseline as revision 0 with the totals of its lines, once', async () => {
    const { projectId, budget } = await plannedWithDraft('600.00', '400.50');
    expect(budget).toMatchObject({
      projectId,
      kind: 'baseline',
      revisionNo: 0,
      status: 'draft',
      currency: 'NPR',
      total: '1000.50',
      totalNpr: '1000.50',
      varianceNpr: null,
      approvalRequestId: null,
      version: 1,
    });
    expect(budget.lines.map((l) => l.nprEquivalent)).toEqual(['600.00', '400.50']);

    expect(
      await refusal(service.create(projectId, { kind: 'baseline', budget: nprDraft('5.00') })),
    ).toMatchObject({ status: 409, code: 'budget_baseline_exists' });
    expect(
      await refusal(
        service.create(projectId, {
          kind: 'revision',
          budget: nprDraft('5.00'),
          reason: 'Scope grew',
        }),
      ),
    ).toMatchObject({ status: 409, code: 'budget_baseline_not_approved' });
  });

  it('prices a foreign-currency budget at the project rate and spreads the NPR rounding over the lines', async () => {
    const customerPartyId = await f.seedCustomer();
    const project = await f.projectTx((tx, actor) =>
      f.lifecycle.createProjectRows(tx, f.scope, actor, {
        name: 'Export portal',
        type: 'software',
        origin: 'manual',
        manualReason: 'No handover yet',
        customerPartyId,
        projectManagerUserId: f.users.pm,
        currency: 'USD',
        fxRate: '133.333333',
        contractValue: '0',
        contractValueNpr: '0',
      }),
    );
    // Each line is NPR 1.33333333; the total NPR 3.99999999 rounds to 4.00, so one line carries the extra paisa.
    // The body's NPR figures (3 x 1.33 = 3.99) are consistent but not what the API books.
    const budget = dto(
      await service.create(project.id, {
        kind: 'baseline',
        budget: {
          currency: 'USD',
          lines: ['Design', 'Build', 'Test'].map((description) => ({
            category: 'labour' as const,
            description,
            amount: '0.01',
            nprEquivalent: '1.33',
          })),
          total: '0.03',
          totalNpr: '3.99',
        },
      }),
    );
    expect(budget).toMatchObject({ currency: 'USD', total: '0.03', totalNpr: '4.00' });
    expect(budget.lines.map((l) => l.nprEquivalent)).toEqual(['1.34', '1.33', '1.33']);

    // A third currency has no agreed rate on this project (a fresh project, so the baseline is not the refusal).
    const other = await f.seedProject('planned');
    expect(
      await refusal(
        service.create(other.projectId, {
          kind: 'baseline',
          budget: { ...nprDraft('1.00'), currency: 'INR' },
        }),
      ),
    ).toMatchObject({ status: 422, code: 'budget_currency_mismatch' });
  });

  it('refuses a caller who may not write the project budget (sales: 404, cannot read it)', async () => {
    const { projectId } = await f.seedProject('planned');
    f.as('sales');
    expect(
      await refusal(service.create(projectId, { kind: 'baseline', budget: nprDraft('1.00') })),
    ).toMatchObject({ status: 404 });
  });
});

describe('B2 submit', () => {
  it('submits to Management with the facts and SoD of the creator and submitter; the creator cannot approve', async () => {
    const { projectId, budget } = await plannedWithDraft('2500.00');
    f.as('otherPm');
    const key = randomUUID();
    const submitted = dto(await service.submit(budget.id, { expectedVersion: 1 }, key));
    expect(submitted.status).toBe('pending_approval');
    // Same key, same body: the stored answer, no second request.
    expect(dto(await service.submit(budget.id, { expectedVersion: 1 }, key))).toEqual(submitted);

    const request = await requestOf(budget.id);
    expect(submitted.approvalRequestId).toBe(request.id);
    expect(request).toMatchObject({
      document_type: 'project_budget',
      document_id: budget.id,
      status: 'pending',
      facts: {
        amountNpr: '2500.00',
        budgetKind: 'baseline',
        requesterIsFounder: false,
        projectId,
      },
    });
    expect([...request.sod_user_ids].sort()).toEqual([f.users.pm, f.users.otherPm].sort());
    const { rows: steps } = await ownerPool.query<{ role_key: string }>(
      'SELECT role_key FROM app.approval_steps WHERE request_id = $1 ORDER BY seq',
      [request.id],
    );
    expect(steps.map((s) => s.role_key)).toEqual(['management']);

    // The creator is listed as Management in the directory, carries the role in the token and holds
    // approvals.requests.act, and is still refused: the engine leaves SoD people out of the step's deciders, so
    // they are answered out_of_scope ("not an approver for the active step") before its separation_of_duties check.
    const request0 = await requestOf(budget.id);
    f.asUser(f.users.pm, 'management');
    tokenRoles = ['management'];
    const creatorTry = await refusal(
      approvals.act(
        request0.id,
        { action: 'approve', expectedVersion: request0.version },
        randomUUID(),
      ),
    );
    expect(creatorTry.status).toBe(403);
    expect(['out_of_scope', 'separation_of_duties']).toContain(creatorTry.reason);
    expect((await budgetRow(budget.id))?.status).toBe('pending_approval');
    expect((await requestOf(budget.id)).status).toBe('pending');

    await decide(budget.id, 'approve');
    expect((await budgetRow(budget.id))?.status).toBe('approved');
  });

  it('control: the same PM, outside the SoD list, may approve (so the refusal above is SoD)', async () => {
    const { projectId } = await f.seedProject('planned');
    f.as('otherPm');
    const budget = dto(
      await service.create(projectId, { kind: 'baseline', budget: nprDraft('10.00') }),
    );
    await service.submit(budget.id, { expectedVersion: 1 }, randomUUID());
    expect((await requestOf(budget.id)).sod_user_ids).toEqual([f.users.otherPm]);
    const request = await requestOf(budget.id);
    f.asUser(f.users.pm, 'management');
    tokenRoles = ['management'];
    await approvals.act(
      request.id,
      { action: 'approve', expectedVersion: request.version },
      randomUUID(),
    );
    expect((await budgetRow(budget.id))?.status).toBe('approved');
  });

  it('refuses to change or resubmit a pending budget', async () => {
    const { budget } = await plannedWithDraft('10.00');
    await service.submit(budget.id, { expectedVersion: 1 }, randomUUID());
    expect(
      await refusal(service.update(budget.id, { expectedVersion: 2, budget: nprDraft('11.00') })),
    ).toMatchObject({ status: 409, code: 'budget_not_editable' });
    expect(
      await refusal(service.submit(budget.id, { expectedVersion: 2 }, randomUUID())),
    ).toMatchObject({ status: 409, code: 'budget_not_draft' });
  });
});

describe('B3 founder step', () => {
  it('adds the Founder after Management above NPR 1,000,000 when the requester is not the Founder', async () => {
    const { budget } = await plannedWithDraft('1000000.01');
    await service.submit(budget.id, { expectedVersion: 1 }, randomUUID());
    const request = await requestOf(budget.id);
    expect(request.facts).toMatchObject({ amountNpr: '1000000.01', requesterIsFounder: false });
    const { rows: steps } = await ownerPool.query<{ role_key: string }>(
      'SELECT role_key FROM app.approval_steps WHERE request_id = $1 ORDER BY seq',
      [request.id],
    );
    expect(steps.map((s) => s.role_key)).toEqual(['management', 'founder']);

    await decide(budget.id, 'approve', 'management');
    expect((await requestOf(budget.id)).status).toBe('pending');
    expect((await budgetRow(budget.id))?.status).toBe('pending_approval');
    await decide(budget.id, 'approve', 'founder');
    expect((await budgetRow(budget.id))?.status).toBe('approved');
  });

  it('routes NPR 1,000,000.00 exactly to Management alone', async () => {
    const { budget } = await plannedWithDraft('1000000.00');
    await service.submit(budget.id, { expectedVersion: 1 }, randomUUID());
    const { rows: steps } = await ownerPool.query<{ role_key: string }>(
      'SELECT role_key FROM app.approval_steps WHERE request_id = $1 ORDER BY seq',
      [(await requestOf(budget.id)).id],
    );
    expect(steps.map((s) => s.role_key)).toEqual(['management']);
  });
});

describe('B4 approved baseline', () => {
  it('stamps baseline_budget_approved_at, unlocks activation, and is immutable', async () => {
    const { projectId, budget } = await plannedWithDraft('1000.00');
    await service.submit(budget.id, { expectedVersion: 1 }, randomUUID());
    expect(
      await refusal(
        f.lifecycle.activate(projectId, {
          expectedVersion: (await f.readProject(projectId)).version,
        }),
      ),
    ).toMatchObject({ status: 409, code: 'project_budget_not_approved' });

    await decide(budget.id, 'approve');
    const approved = dto(await service.get(budget.id));
    expect(approved.status).toBe('approved');
    expect(approved.approvalRequestId).not.toBeNull();
    expect(approved.approvedAt).not.toBeNull();
    const project = await f.readProject(projectId);
    expect(project.baselineBudgetApprovedAt).not.toBeNull();

    const active = await f.lifecycle.activate(projectId, { expectedVersion: project.version });
    expect(active.status).toBe('active');

    expect(
      await refusal(
        service.update(budget.id, { expectedVersion: approved.version, budget: nprDraft('1.00') }),
      ),
    ).toMatchObject({ status: 409, code: 'budget_not_editable' });

    const direct = (q: ReturnType<typeof sql>) =>
      f
        .systemTx((tx) => tx.execute(q))
        .then(
          () => undefined,
          (e: unknown) => projectPgError(e),
        );
    expect(
      await direct(
        sql`UPDATE app.project_budgets SET total_amount = 1.00, total_npr_equiv = 1.00 WHERE id = ${budget.id}`,
      ),
    ).toEqual({ code: '23514', constraint: 'project_budgets_immutable_check' });
    expect(
      await direct(
        sql`UPDATE app.project_budget_lines SET description = 'Changed' WHERE budget_id = ${budget.id}`,
      ),
    ).toEqual({ code: '23514', constraint: 'project_budget_lines_immutable_check' });
  });

  it('refuses a decision on a budget that is not pending (subject, 409)', async () => {
    const { budget } = await plannedWithDraft('10.00');
    expect(
      await refusal(f.systemTx((tx) => subject.onDecided(tx, budget.id, 'approved'))),
    ).toMatchObject({ status: 409, code: 'budget_not_pending' });
  });
});

describe('B5 revisions', () => {
  it('an approved revision supersedes the version in force in the same decision; variance against it', async () => {
    const { projectId, baselineId } = await plannedWithApprovedBaseline('1000.00');
    const revision = dto(
      await service.create(projectId, {
        kind: 'revision',
        budget: nprDraft('1200.00'),
        reason: 'Customer added a module',
      }),
    );
    expect(revision).toMatchObject({ kind: 'revision', revisionNo: 1, varianceNpr: '200.00' });
    await service.submit(revision.id, { expectedVersion: 1 }, randomUUID());
    // Still in force while the revision waits.
    expect((await budgetRow(baselineId))?.status).toBe('approved');

    await decide(revision.id, 'approve');
    const baseline = await budgetRow(baselineId);
    expect(baseline).toMatchObject({ status: 'superseded', superseded_by_budget_id: revision.id });
    expect(baseline?.superseded_at).not.toBeNull();
    expect(baseline?.approved_at).not.toBeNull();
    const list = (await service.list(projectId)).map(dto);
    expect(list.map((b) => [b.revisionNo, b.status])).toEqual([
      [0, 'superseded'],
      [1, 'approved'],
    ]);
    expect(list[1]?.varianceNpr).toBe('200.00');
    const { rows } = await ownerPool.query<{ n: string }>(
      `SELECT count(*) AS n FROM app.project_budgets WHERE project_id = $1 AND status = 'approved'`,
      [projectId],
    );
    expect(rows[0]?.n).toBe('1');
  });

  it('returned goes back to an editable draft; rejected reopens on edit', async () => {
    const { projectId } = await plannedWithApprovedBaseline('1000.00');
    const revision = dto(
      await service.create(projectId, {
        kind: 'revision',
        budget: nprDraft('900.00'),
        reason: 'Descoped reporting',
      }),
    );
    expect(revision.varianceNpr).toBe('-100.00');
    await service.submit(revision.id, { expectedVersion: 1 }, randomUUID());
    await decide(revision.id, 'return');
    const returned = dto(await service.get(revision.id));
    expect(returned).toMatchObject({ status: 'draft', approvalRequestId: null });

    const edited = dto(
      await service.update(revision.id, {
        expectedVersion: returned.version,
        budget: nprDraft('950.00'),
      }),
    );
    expect(edited).toMatchObject({ status: 'draft', total: '950.00', varianceNpr: '-50.00' });
    await service.submit(revision.id, { expectedVersion: edited.version }, randomUUID());
    await decide(revision.id, 'reject');
    const rejected = await budgetRow(revision.id);
    expect(rejected?.status).toBe('rejected');
    const reopened = dto(
      await service.update(revision.id, {
        expectedVersion: edited.version + 2,
        budget: nprDraft('1.00'),
      }),
    );
    expect(reopened).toMatchObject({ status: 'draft', total: '1.00', approvalRequestId: null });
  });

  it('a rejected revision overtaken by a later one cannot be reopened', async () => {
    const { projectId } = await plannedWithApprovedBaseline('1000.00');
    const first = dto(
      await service.create(projectId, {
        kind: 'revision',
        budget: nprDraft('900.00'),
        reason: 'Descoped reporting',
      }),
    );
    await service.submit(first.id, { expectedVersion: 1 }, randomUUID());
    await decide(first.id, 'reject');
    await service.create(projectId, {
      kind: 'revision',
      budget: nprDraft('950.00'),
      reason: 'Smaller descope',
    });
    const rejected = dto(await service.get(first.id));
    expect(
      await refusal(
        service.update(first.id, {
          expectedVersion: rejected.version,
          budget: nprDraft('1.00'),
        }),
      ),
    ).toMatchObject({ status: 409, code: 'budget_out_of_date' });
    expect((await budgetRow(first.id))?.status).toBe('rejected');
  });
});

describe('small-team project budget approval', () => {
  it('uses a Founder when Management is absent while keeping default SoD for the budget author', async () => {
    const savedManagement = roles.management ?? [];
    roles.management = [];
    try {
      f.as('founder');
      const project = await f.lifecycle.createManual(
        {
          name: 'Operations-managed project',
          type: 'software',
          reason: 'Internal project',
          projectManagerUserId: f.users.operations_head,
        },
        randomUUID(),
      );
      f.as('operations_head');
      await f.lifecycle.markPlanned(project.id, { expectedVersion: project.version });
      const budget = await service.create(project.id, {
        kind: 'baseline',
        budget: nprDraft('1000.00'),
      });
      await service.submit(budget.id, { expectedVersion: budget.version }, randomUUID());
      const request = await requestOf(budget.id);
      expect(request.status).toBe('pending');
      expect(request.sod_user_ids).toContain(f.users.operations_head);
      tokenRoles = ['operations_head'];
      expect(
        await refusal(
          approvals.act(
            request.id,
            { action: 'approve', expectedVersion: request.version },
            randomUUID(),
          ),
        ),
      ).toMatchObject({ status: 404 }); // Operations has no approval assignment or act grant.
      expect((await decide(budget.id, 'approve', 'founder')).status).toBe('approved');
      f.as('operations_head');
      expect(
        (
          await f.lifecycle.activate(project.id, {
            expectedVersion: (await f.readProject(project.id)).version,
          })
        ).status,
      ).toBe('active');
    } finally {
      roles.management = savedManagement;
    }
  });

  it.each([false, true])('activates a project in a small team (sole Founder: %s)', async (sole) => {
    const settings = new SettingsService(f.db);
    const absent = Object.entries(f.users)
      .filter(([person]) => person !== 'founder' && (sole || person !== 'operations_head'))
      .map(([, id]) => id);
    const savedManagement = roles.management ?? [];
    // Real membership/presence rows are used for the R-66 sole-Founder exception.
    await f.systemTx(async (tx) => {
      for (const id of absent) {
        await tx.execute(sql`UPDATE app.users SET status = 'inactive' WHERE id = ${id}`);
      }
      await settings.set(tx, 'approvals.enforce_same_person_block', sole);
    });
    roles.management = [];
    try {
      f.as('founder');
      const project = await f.lifecycle.createManual(
        {
          name: 'Small team project',
          type: 'software',
          reason: 'Internal project',
          projectManagerUserId: f.users.founder,
        },
        randomUUID(),
      );
      await f.lifecycle.markPlanned(project.id, { expectedVersion: project.version });
      const budget = await service.create(project.id, {
        kind: 'baseline',
        budget: nprDraft('1000.00'),
      });
      await service.submit(budget.id, { expectedVersion: budget.version }, randomUUID());
      const request = await requestOf(budget.id);
      expect(request.status).toBe('pending');
      expect((await decide(budget.id, 'approve', 'founder')).status).toBe('approved');
      f.as('founder');
      expect(
        (
          await f.lifecycle.activate(project.id, {
            expectedVersion: (await f.readProject(project.id)).version,
          })
        ).status,
      ).toBe('active');
      if (!sole) {
        const result = await ownerPool.query<{ meta: unknown }>(
          "SELECT meta FROM audit.audit_events WHERE entity_id = $1 AND action = 'approvals.approve'",
          [request.id],
        );
        expect(result.rows[0]?.meta).toMatchObject({ samePersonApprovalOverride: true });
      }
    } finally {
      roles.management = savedManagement;
      await f.systemTx(async (tx) => {
        for (const id of absent) {
          await tx.execute(sql`UPDATE app.users SET status = 'active' WHERE id = ${id}`);
        }
        await settings.set(tx, 'approvals.enforce_same_person_block', true);
      });
    }
  });
});
