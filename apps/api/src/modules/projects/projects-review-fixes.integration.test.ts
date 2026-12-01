// Review fixes of ProjectsLifecycleService against a migrated database (P5-U3 DESIGN P1, P6, B6 and section 4): only
// the assigned PM completes a closure item; the waiver pre-check is the deferred trigger's own predicate; a change
// request id replays in any case; a manual project's customer and contact are checked before the insert. Plus the
// pg-errors mappings those rely on. Real: the lifecycle service, ApprovalsService on the published
// PROJECT_BUDGET_WORKFLOW_SPEC, AuditService and the 0224/0226 triggers. Faked: the request context (caller), notify
// and the role directory. Setup: projects.test-fixture.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { type CreateManualProjectBody, type ProjectBudgetDraft } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  ConflictException,
  HttpException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  PROJECT_BUDGET_DOCUMENT_TYPE,
  PROJECT_BUDGET_WORKFLOW_SPEC,
} from '../access-settings/access-catalogue';
import { mapProjectDbError } from './pg-errors';
import { ProjectBudgetSubject } from './project-budget.subject';
import { lockProject } from './project-lock';
import { createProjectsFixture, type ProjectsFixture } from './projects.test-fixture';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let f: ProjectsFixture;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  f = await createProjectsFixture({ db: drizzle({ client: appPool }), ownerPool });
  // First: the fixture's seedApprovedBaseline would otherwise make an empty project_budget workflow on first use.
  await f.publishWorkflow(
    PROJECT_BUDGET_DOCUMENT_TYPE,
    'Project budget',
    PROJECT_BUDGET_WORKFLOW_SPEC,
  );
  f.approvals.registerSubject(new ProjectBudgetSubject(f.lifecycle, f.audit));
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

/** The state of one closure item, read as the owner. */
async function closureState(projectId: string, item: string): Promise<string | undefined> {
  const { rows } = await ownerPool.query<{ state: string }>(
    'SELECT state FROM app.project_closure_checklists WHERE project_id = $1 AND item = $2',
    [projectId, item],
  );
  return rows[0]?.state;
}

describe('P6 closure item: the assigned PM only', () => {
  it('another PM with full PM grants (project.close at all) cannot complete it', async () => {
    const { projectId } = await f.seedProject('active');
    const before = await f.readProject(projectId);
    f.as('otherPm');
    expect(
      await refusal(
        f.lifecycle.completeClosureItem(projectId, {
          expectedVersion: before.version,
          item: 'billing_complete',
        }),
      ),
    ).toEqual({ status: 403, code: 'not_project_manager' });
    expect(await closureState(projectId, 'billing_complete')).toBe('open');
    expect((await f.readProject(projectId)).version).toBe(before.version);

    f.as('pm');
    const dto = await f.lifecycle.completeClosureItem(projectId, {
      expectedVersion: before.version,
      item: 'billing_complete',
    });
    expect(dto.closure.find((c) => c.item === 'billing_complete')?.state).toBe('done');
  });
});

describe('waiver pre-check matches the deferred trigger', () => {
  it('a waiver approved for another project is 422 waiver_not_approved and the item stays open', async () => {
    const { projectId } = await f.seedProject('uat');
    const { projectId: otherProjectId } = await f.seedProject('uat');
    const { approvalRequestId } = await f.seedApprovedUatWaiver(otherProjectId);
    const before = await f.readProject(projectId);
    // Refused by the pre-check itself, before COMMIT runs the deferred trigger (which pg-errors maps the same way).
    let beforeCommit: { status: number; code: unknown } | undefined;
    expect(
      await refusal(
        f.projectTx(async (tx, actor) => {
          const attempt = f.lifecycle.markClosureItemWaived(tx, f.scope, actor, {
            projectId,
            waiverApprovalRequestId: approvalRequestId,
          });
          beforeCommit = await refusal(attempt);
          await attempt;
        }),
      ),
    ).toEqual({ status: 422, code: 'waiver_not_approved' });
    expect(beforeCommit).toEqual({ status: 422, code: 'waiver_not_approved' });
    expect(await closureState(projectId, 'uat_signed_off')).toBe('open');
    expect((await f.readProject(projectId)).version).toBe(before.version);
  });
});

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

/** An active project (approved baseline) planned from 2026-12-01 to 2027-01-31. */
async function activeProjectWithPlan(): Promise<string> {
  const { projectId } = await f.seedProject('active');
  await f.projectTx(async (tx) => {
    await lockProject(tx, f.scope, projectId);
    await tx.execute(sql`UPDATE app.projects
        SET planned_start = '2026-12-01', planned_end = '2027-01-31', version = version + 1
        WHERE id = ${projectId}`);
  });
  return projectId;
}

function applyCr(projectId: string, changeRequestId: string) {
  return f.projectTx((tx, actor) =>
    f.lifecycle.applyApprovedCrPlanAndBudgetRevision(tx, f.scope, actor, {
      projectId,
      changeRequestId,
      reason: 'CR: two more screens',
      submittedByUserId: f.users.pm,
      plannedEndDeltaDays: 7,
      budget: revision,
    }),
  );
}

async function revisionsOf(projectId: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM app.project_budgets WHERE project_id = $1 AND kind = 'revision'",
    [projectId],
  );
  return Number(rows[0]?.n);
}

describe('change request replay ignores the UUID case', () => {
  it.each([
    ['lower then upper', (id: string) => id, (id: string) => id.toUpperCase()],
    ['upper then lower', (id: string) => id.toUpperCase(), (id: string) => id],
  ])('%s: no second plan bump or budget revision, same ids', async (_, first, second) => {
    const projectId = await activeProjectWithPlan();
    const before = await f.readProject(projectId);
    const changeRequestId = randomUUID();
    const applied = await applyCr(projectId, first(changeRequestId));
    const again = await applyCr(projectId, second(changeRequestId));
    expect(again).toEqual(applied);
    expect(applied.budgetId).not.toBeNull();
    const after = await f.readProject(projectId);
    expect({ planVersion: after.planVersion, plannedEnd: after.plannedEnd }).toEqual({
      planVersion: before.planVersion + 1,
      plannedEnd: '2027-02-07',
    });
    expect(await revisionsOf(projectId)).toBe(1);
    const { rows } = await ownerPool.query<{ meta: { changeRequestId?: unknown } }>(
      "SELECT meta FROM audit.audit_events WHERE entity_id = $1 AND action = 'project.plan_revised'",
      [projectId],
    );
    expect(rows.map((r) => r.meta.changeRequestId)).toEqual([changeRequestId.toLowerCase()]);
  });
});

describe('manual create checks the customer and contact', () => {
  function bodyFor(
    customerPartyId: string,
    extra: Partial<CreateManualProjectBody> = {},
  ): CreateManualProjectBody {
    return {
      name: `Manual ${randomUUID().slice(0, 8)}`,
      type: 'software',
      customerPartyId,
      projectManagerUserId: f.users.pm,
      reason: 'Signed on paper before the CRM existed',
      ...extra,
    };
  }

  async function projectsNamed(name: string): Promise<number> {
    const { rows } = await ownerPool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM app.projects WHERE name = $1',
      [name],
    );
    return Number(rows[0]?.n);
  }

  async function seedContact(customerId: string): Promise<string> {
    return f.systemTx(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`INSERT INTO app.customer_contacts
          (tenant_id, customer_id, full_name)
        VALUES (${f.scope.tenantId}, ${customerId}, 'Sita Sharma') RETURNING id::text AS id`);
      const id = rows[0]?.id;
      if (id === undefined) throw new Error('no contact inserted');
      return id;
    });
  }

  beforeEach(() => {
    f.as('pmo');
  });

  it('an unknown customer is 422 invalid_customer and no project is made', async () => {
    const body = bodyFor(randomUUID());
    expect(await refusal(f.lifecycle.createManual(body, randomUUID()))).toEqual({
      status: 422,
      code: 'invalid_customer',
    });
    expect(await projectsNamed(body.name)).toBe(0);
  });

  it("another customer's contact is 422 invalid_contact and no project is made", async () => {
    const customer = await f.seedCustomer();
    const otherCustomer = await f.seedCustomer();
    const otherContact = await seedContact(otherCustomer);
    const body = bodyFor(customer, { customerContactId: otherContact });
    expect(await refusal(f.lifecycle.createManual(body, randomUUID()))).toEqual({
      status: 422,
      code: 'invalid_contact',
    });
    expect(await projectsNamed(body.name)).toBe(0);

    // The customer's own contact is accepted.
    const ownContact = await seedContact(customer);
    const ok = bodyFor(customer, { customerContactId: ownContact });
    await f.lifecycle.createManual(ok, randomUUID());
    expect(await projectsNamed(ok.name)).toBe(1);
  });
});

describe('pg-errors backstop mappings', () => {
  const mapped = (err: unknown): unknown => {
    try {
      mapProjectDbError(err);
    } catch (e) {
      return e;
    }
    throw new Error('mapProjectDbError returned');
  };
  const codeOf = (e: unknown) => (e as HttpException).getResponse() as { code?: unknown };

  it.each([
    ['projects_customer_fk', 'invalid_customer'],
    ['projects_customer_party_fk', 'invalid_customer'],
    ['projects_customer_contact_fk', 'invalid_contact'],
  ])('23503 %s -> 422 %s, bare or wrapped as cause', (constraint, code) => {
    for (const err of [
      { code: '23503', constraint },
      new Error('drizzle', { cause: { code: '23503', constraint } }),
    ]) {
      const e = mapped(err);
      expect(e).toBeInstanceOf(UnprocessableEntityException);
      expect(codeOf(e).code).toBe(code);
    }
  });

  it('23514 project_closure_checklists_waiver_approval_check -> 422 waiver_not_approved', () => {
    const e = mapped({
      code: '23514',
      constraint: 'project_closure_checklists_waiver_approval_check',
    });
    expect(e).toBeInstanceOf(UnprocessableEntityException);
    expect(codeOf(e).code).toBe('waiver_not_approved');
  });

  it('an unknown 23503 constraint is rethrown unchanged; known check mappings still hold', () => {
    const unknown = { code: '23503', constraint: 'projects_department_fk' };
    expect(mapped(unknown)).toBe(unknown);
    expect(mapped({ code: '23514', constraint: 'projects_closure_check' })).toBeInstanceOf(
      ConflictException,
    );
  });
});
