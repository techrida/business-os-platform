// ProjectsLifecycleService against a migrated database (P5-U3 DESIGN P2, P3, P4, P6, P7, X1, X2, X5 and the
// pg-errors backstop): the real service, AuditService, NumberingService and the 0224/0226 triggers. Faked: the
// request context (caller) and notify (spies). Setup: projects.test-fixture.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  HoldProjectBodySchema,
  ProjectDtoSchema,
  RevertProjectFromUatBodySchema,
} from '@bos/contracts';
import { HttpException } from '@nestjs/common';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import {
  PROJECT_BUDGET_DOCUMENT_TYPE,
  PROJECT_BUDGET_WORKFLOW_SPEC,
} from '../access-settings/access-catalogue';
import { mapProjectDbError, projectPgError } from './pg-errors';
import { lockProject, PROJECT_TX_TRIES, withProjectTx } from './project-lock';
import { PROJECT_CANCELLATION_DOCUMENT_TYPE } from './projects-lifecycle.service';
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

const version = async (projectId: string) => (await f.readProject(projectId)).version;

async function auditOf(projectId: string): Promise<{ action: string; meta: unknown }[]> {
  const { rows } = await ownerPool.query<{ action: string; meta: unknown }>(
    'SELECT action, meta FROM audit.audit_events WHERE entity_id = $1 ORDER BY occurred_at, id',
    [projectId],
  );
  return rows;
}

async function pendingCancellation(projectId: string): Promise<string> {
  return f.insertApprovalRequest({
    documentType: PROJECT_CANCELLATION_DOCUMENT_TYPE,
    documentId: projectId,
    status: 'pending',
    facts: { projectId, requesterIsFounder: false },
  });
}

describe('creating the project rows and reading a project', () => {
  it('makes a Draft with its PM on the team, five open closure items and the default PM states', async () => {
    const { projectId } = await f.seedProject('draft');
    const dto = ProjectDtoSchema.parse(await f.lifecycle.get(projectId));
    expect(dto.status).toBe('draft');
    expect(dto.code).toMatch(/^PRJ/);
    expect(dto.planVersion).toBe(1);
    expect(dto.team).toEqual([
      expect.objectContaining({ userId: f.users.pm, projectRole: 'Project Manager' }),
    ]);
    expect(dto.closure.map((c) => [c.item, c.state])).toEqual([
      ['deliverables_accepted', 'open'],
      ['uat_signed_off', 'open'],
      ['billing_complete', 'open'],
      ['support_handover', 'open'],
      ['profitability_reviewed', 'open'],
    ]);
    expect(dto).not.toHaveProperty('budgetCostNpr');
    const { rows } = await ownerPool.query<{ group: string; is_default: boolean }>(
      'SELECT "group", is_default FROM app.pm_states WHERE project_id = $1 ORDER BY sequence',
      [projectId],
    );
    expect(rows.map((r) => r.group)).toEqual([
      'backlog',
      'unstarted',
      'started',
      'completed',
      'cancelled',
    ]);
    expect(rows.filter((r) => r.is_default)).toHaveLength(1);
  });

  it('hides a project from a Sales user who does not own it (404)', async () => {
    const { projectId } = await f.seedProject('draft');
    f.as('sales');
    expect(await refusal(f.lifecycle.get(projectId))).toMatchObject({ status: 404 });
  });

  it('publishes a workflow for the other projects tests (fixture publishWorkflow)', async () => {
    await f.publishWorkflow(
      PROJECT_BUDGET_DOCUMENT_TYPE,
      'Project budget',
      PROJECT_BUDGET_WORKFLOW_SPEC,
    );
    const { rows } = await ownerPool.query<{ status: string }>(
      `SELECT v.status FROM app.workflow_definitions d
         JOIN app.workflow_versions v ON v.id = d.current_version_id
        WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.key = $3`,
      [f.scope.tenantId, f.scope.organizationId, PROJECT_BUDGET_DOCUMENT_TYPE],
    );
    expect(rows).toEqual([{ status: 'published' }]);
  });

  it('seeds a confirmed sales order with its schedule for the other projects tests', async () => {
    const so = await f.seedConfirmedSalesOrder();
    const { rows } = await ownerPool.query<{ status: string; lines: string }>(
      `SELECT o.status, (SELECT count(*) FROM app.billing_schedule_lines l WHERE l.sales_order_id = o.id) AS lines
         FROM app.sales_orders o WHERE o.id = $1`,
      [so.salesOrderId],
    );
    expect(rows[0]).toEqual({ status: 'confirmed', lines: '2' });
  });
});

describe('P2 activation', () => {
  it('refuses activation without an approved baseline (409 project_budget_not_approved)', async () => {
    const { projectId } = await f.seedProject('planned');
    expect(
      await refusal(f.lifecycle.activate(projectId, { expectedVersion: await version(projectId) })),
    ).toEqual({ status: 409, code: 'project_budget_not_approved' });
    expect((await f.readProject(projectId)).status).toBe('planned');
  });

  it('maps the database backstop (projects_activation_check) to the same code', async () => {
    const { projectId } = await f.seedProject('planned');
    // The timestamp alone passes the API pre-check, but no approved baseline budget row exists.
    await f.projectTx((tx) =>
      f.lifecycle.recordBaselineApproved(tx, f.scope, { projectId, at: new Date() }),
    );
    expect(
      await refusal(f.lifecycle.activate(projectId, { expectedVersion: await version(projectId) })),
    ).toEqual({ status: 409, code: 'project_budget_not_approved' });
  });

  it('lets only the project PM activate, once the baseline is approved', async () => {
    const { projectId } = await f.seedProject('planned');
    await f.seedApprovedBaseline(projectId);
    await f.projectTx((tx) =>
      f.lifecycle.recordBaselineApproved(tx, f.scope, { projectId, at: new Date() }),
    );
    f.as('otherPm');
    expect(
      await refusal(f.lifecycle.activate(projectId, { expectedVersion: await version(projectId) })),
    ).toEqual({ status: 403, code: 'not_project_manager' });
    f.as('pm');
    const dto = await f.lifecycle.activate(projectId, {
      expectedVersion: await version(projectId),
    });
    expect(dto.status).toBe('active');
    expect((await auditOf(projectId)).map((a) => a.action)).toContain('project.activated');
  });
});

describe('P3 completion through UAT', () => {
  it('refuses active -> completed directly (409 invalid_transition)', async () => {
    const { projectId } = await f.seedProject('active');
    expect(
      await refusal(f.lifecycle.complete(projectId, { expectedVersion: await version(projectId) })),
    ).toEqual({ status: 409, code: 'invalid_transition' });
  });

  it('maps a direct active -> completed write to 409 invalid_transition (projects_transition_check)', async () => {
    const { projectId } = await f.seedProject('active');
    expect(
      await refusal(
        f.projectTx(async (tx) => {
          await lockProject(tx, f.scope, projectId);
          await tx.execute(
            sql`UPDATE app.projects SET status = 'completed', completed_at = now() WHERE id = ${projectId}`,
          );
        }),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition' });
  });

  it('refuses completion until the closure is complete and while a critical UAT finding is open', async () => {
    const { projectId } = await f.seedProject('uat');
    const complete = async () =>
      f.lifecycle.complete(projectId, { expectedVersion: await version(projectId) });
    expect(await refusal(complete())).toEqual({ status: 409, code: 'closure_incomplete' });
    for (const item of [
      'deliverables_accepted',
      'uat_signed_off',
      'billing_complete',
      'support_handover',
    ] as const) {
      await f.lifecycle.completeClosureItem(projectId, {
        expectedVersion: await version(projectId),
        item,
      });
    }
    expect(await refusal(complete())).toEqual({ status: 409, code: 'closure_incomplete' });
    await f.lifecycle.completeClosureItem(projectId, {
      expectedVersion: await version(projectId),
      item: 'profitability_reviewed',
    });
    const observationId = await f.seedOpenCriticalObservation(projectId);
    expect(await refusal(complete())).toEqual({ status: 409, code: 'uat_blocker_open' });
    await f.projectTx(async (tx) => {
      await lockProject(tx, f.scope, projectId);
      await tx.execute(
        sql`UPDATE app.uat_observations SET status = 'fixed', version = version + 1 WHERE id = ${observationId}`,
      );
    });
    const dto = await complete();
    expect(dto.status).toBe('completed');
    expect((await f.readProject(projectId)).completedAt).not.toBeNull();
  });
});

describe('P4 reasons', () => {
  it('needs a reason to hold or to revert from UAT (the bodies refuse a blank one)', () => {
    expect(HoldProjectBodySchema.safeParse({ expectedVersion: 1, reason: ' ' }).success).toBe(
      false,
    );
    expect(
      RevertProjectFromUatBodySchema.safeParse({ expectedVersion: 1, reason: '' }).success,
    ).toBe(false);
  });

  it('reverts UAT -> active with the reason audited', async () => {
    const { projectId } = await f.seedProject('uat');
    const dto = await f.lifecycle.revertFromUat(projectId, {
      expectedVersion: await version(projectId),
      reason: 'Payments page fails',
    });
    expect(dto.status).toBe('active');
    const revert = (await auditOf(projectId)).find((a) => a.action === 'project.uat_reverted');
    expect(revert?.meta).toEqual({ reason: 'Payments page fails' });
  });

  it('holds with a reason, resumes clearing it, and waits on the customer with a reason', async () => {
    const { projectId } = await f.seedProject('active');
    await f.lifecycle.hold(projectId, {
      expectedVersion: await version(projectId),
      reason: 'Site closed',
    });
    let row = await f.readProject(projectId);
    expect([row.status, row.holdReason, row.heldAt === null]).toEqual([
      'on_hold',
      'Site closed',
      false,
    ]);
    await f.lifecycle.resume(projectId, { expectedVersion: row.version });
    row = await f.readProject(projectId);
    expect([row.status, row.holdReason, row.heldAt]).toEqual(['active', null, null]);
    await f.lifecycle.awaitCustomer(projectId, {
      expectedVersion: row.version,
      reason: 'Waiting for content',
    });
    // Resume is only from On Hold: awaiting_customer goes back through resumeFromCustomer.
    expect(
      await refusal(f.lifecycle.resume(projectId, { expectedVersion: await version(projectId) })),
    ).toEqual({ status: 409, code: 'invalid_transition' });
    const back = await f.lifecycle.resumeFromCustomer(projectId, {
      expectedVersion: await version(projectId),
    });
    expect(back.status).toBe('active');
    const waited = (await auditOf(projectId)).find((a) => a.action === 'project.awaiting_customer');
    expect(waited?.meta).toEqual({ reason: 'Waiting for content' });
  });

  it('refuses a stale expectedVersion (409)', async () => {
    const { projectId } = await f.seedProject('draft');
    const stale = (await version(projectId)) - 1;
    expect(
      await refusal(f.lifecycle.markPlanned(projectId, { expectedVersion: stale })),
    ).toMatchObject({ status: 409 });
  });
});

describe('P6 closure items', () => {
  it('lets the PM mark an item done once; a reader without project.close is refused', async () => {
    const { projectId } = await f.seedProject('active');
    f.as('finance');
    expect(
      await refusal(
        f.lifecycle.completeClosureItem(projectId, {
          expectedVersion: await version(projectId),
          item: 'billing_complete',
        }),
      ),
    ).toMatchObject({ status: 403 });
    f.as('pm');
    const dto = await f.lifecycle.completeClosureItem(projectId, {
      expectedVersion: await version(projectId),
      item: 'billing_complete',
      note: 'All invoices issued',
    });
    const entry = dto.closure.find((c) => c.item === 'billing_complete');
    expect(entry).toMatchObject({ state: 'done', note: 'All invoices issued' });
    expect(entry?.completedByUserId).toBe(f.users.pm);
    expect(
      await refusal(
        f.lifecycle.completeClosureItem(projectId, {
          expectedVersion: await version(projectId),
          item: 'billing_complete',
        }),
      ),
    ).toEqual({ status: 409, code: 'closure_item_not_open' });
  });

  it('waives the UAT sign-off only through an approved uat_waiver request', async () => {
    const { projectId } = await f.seedProject('uat');
    const pending = await f.insertApprovalRequest({
      documentType: 'uat_waiver',
      documentId: randomUUID(),
      status: 'pending',
    });
    expect(
      await refusal(
        f.projectTx((tx, actor) =>
          f.lifecycle.markClosureItemWaived(tx, f.scope, actor, {
            projectId,
            waiverApprovalRequestId: pending,
          }),
        ),
      ),
    ).toEqual({ status: 422, code: 'waiver_not_approved' });
    const { approvalRequestId } = await f.seedApprovedUatWaiver(projectId);
    await f.projectTx((tx, actor) =>
      f.lifecycle.markClosureItemWaived(tx, f.scope, actor, {
        projectId,
        waiverApprovalRequestId: approvalRequestId,
      }),
    );
    const dto = ProjectDtoSchema.parse(await f.lifecycle.get(projectId));
    expect(dto.closure.find((c) => c.item === 'uat_signed_off')).toMatchObject({
      state: 'waived',
      waiverApprovalRequestId: approvalRequestId,
    });
  });
});

describe('P7 lock rule', () => {
  it('lockProject holds the project row FOR NO KEY UPDATE and is a 404 for an unknown project', async () => {
    const { projectId } = await f.seedProject('draft');
    await f.projectTx(async (tx) => {
      await lockProject(tx, f.scope, projectId);
      const other = withTx(f.db, f.scope, systemActor('projects-test'), (t2) =>
        t2.execute(
          sql`SELECT id FROM app.projects WHERE id = ${projectId} FOR NO KEY UPDATE NOWAIT`,
        ),
      );
      const failed = await other.then(
        () => undefined,
        (error: unknown) => projectPgError(error)?.code,
      );
      expect(failed).toBe('55P03');
    });
    expect(
      await refusal(f.projectTx((tx) => lockProject(tx, f.scope, randomUUID()))),
    ).toMatchObject({ status: 404 });
  });

  it('withProjectTx retries the whole transaction on 40P01, at most PROJECT_TX_TRIES times', async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    let calls = 0;
    const result = await withProjectTx(f.db, f.scope, systemActor('projects-test'), () => {
      calls++;
      return calls === 1 ? Promise.reject(deadlock) : Promise.resolve('done');
    });
    expect([result, calls]).toEqual(['done', 2]);
    calls = 0;
    await expect(
      withProjectTx(f.db, f.scope, systemActor('projects-test'), () => {
        calls++;
        return Promise.reject(deadlock);
      }),
    ).rejects.toBe(deadlock);
    expect(calls).toBe(PROJECT_TX_TRIES);
  });

  it('mapProjectDbError rethrows an error it does not know', () => {
    const unknown = Object.assign(new Error('x'), { code: '23514', constraint: 'other_check' });
    expect(() => mapProjectDbError(unknown)).toThrow(unknown);
  });
});

describe('X1/P5 cancellation from an approved request', () => {
  it('cancels an On Hold project and clears held_at and hold_reason in the same update', async () => {
    const { projectId } = await f.seedProject('on_hold');
    const approvalRequestId = await f.insertApprovalRequest({
      documentType: PROJECT_CANCELLATION_DOCUMENT_TYPE,
      documentId: projectId,
      status: 'approved',
      facts: { projectId, requesterIsFounder: false },
    });
    await f.projectTx((tx, actor) =>
      f.lifecycle.cancelFromApproval(tx, f.scope, actor, {
        projectId,
        approvalRequestId,
        reason: 'Customer withdrew',
      }),
    );
    const row = await f.readProject(projectId);
    expect({
      status: row.status,
      heldAt: row.heldAt,
      holdReason: row.holdReason,
      cancelReason: row.cancelReason,
      cancelApprovalRequestId: row.cancelApprovalRequestId,
      cancelled: row.cancelledAt !== null,
    }).toEqual({
      status: 'cancelled',
      heldAt: null,
      holdReason: null,
      cancelReason: 'Customer withdrew',
      cancelApprovalRequestId: approvalRequestId,
      cancelled: true,
    });
  });

  it('refuses to cancel a completed project (409)', async () => {
    const { projectId } = await f.seedProject('completed');
    const approvalRequestId = await f.insertApprovalRequest({
      documentType: PROJECT_CANCELLATION_DOCUMENT_TYPE,
      documentId: projectId,
      status: 'approved',
      facts: { projectId, requesterIsFounder: false },
    });
    expect(
      await refusal(
        f.projectTx((tx, actor) =>
          f.lifecycle.cancelFromApproval(tx, f.scope, actor, {
            projectId,
            approvalRequestId,
            reason: 'Too late',
          }),
        ),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition' });
  });

  it('maps a cancellation on a request that is not approved to 409 cancellation_not_approved', async () => {
    const { projectId } = await f.seedProject('planned');
    const requestId = await pendingCancellation(projectId);
    expect(
      await refusal(
        f.projectTx((tx, actor) =>
          f.lifecycle.cancelFromApproval(tx, f.scope, actor, {
            projectId,
            approvalRequestId: requestId,
            reason: 'Not decided yet',
          }),
        ),
      ),
    ).toEqual({ status: 409, code: 'cancellation_not_approved' });
    expect((await f.readProject(projectId)).status).toBe('planned');
  });
});

describe('X2 a pending cancellation freezes the lifecycle', () => {
  it('refuses every other move with 409 cancellation_pending, HTTP and in-tx', async () => {
    const { projectId } = await f.seedProject('active');
    await pendingCancellation(projectId);
    expect(
      await refusal(
        f.lifecycle.hold(projectId, { expectedVersion: await version(projectId), reason: 'x' }),
      ),
    ).toEqual({ status: 409, code: 'cancellation_pending' });
    expect(
      await refusal(
        f.lifecycle.moveToUat(projectId, { expectedVersion: await version(projectId) }),
      ),
    ).toEqual({ status: 409, code: 'cancellation_pending' });
    expect(
      await refusal(
        f.projectTx((tx, actor) => f.lifecycle.transitionToUat(tx, f.scope, actor, { projectId })),
      ),
    ).toEqual({ status: 409, code: 'cancellation_pending' });
    expect((await f.readProject(projectId)).status).toBe('active');
  });
});

describe('X5 in-tx exports', () => {
  it('moves active -> uat -> active and bumps the plan version in the caller transaction', async () => {
    const { projectId } = await f.seedProject('active');
    const changeRequestId = randomUUID();
    await f.projectTx(async (tx, actor) => {
      const uat = await f.lifecycle.transitionToUat(tx, f.scope, actor, { projectId });
      expect(uat.status).toBe('uat');
      const back = await f.lifecycle.revertFromUatToActive(tx, f.scope, actor, {
        projectId,
        reason: 'Customer found gaps',
      });
      expect(back.status).toBe('active');
      const bumped = await f.lifecycle.bumpPlanVersion(tx, f.scope, actor, {
        projectId,
        reason: 'Approved CR moves the end date',
        changeRequestId,
      });
      expect(bumped.planVersion).toBe(2);
    });
    const actions = (await auditOf(projectId)).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'project.uat_started',
        'project.uat_reverted',
        'project.plan_version_bumped',
      ]),
    );
    const bump = (await auditOf(projectId)).find((a) => a.action === 'project.plan_version_bumped');
    expect(bump?.meta).toEqual({ reason: 'Approved CR moves the end date', changeRequestId });
  });
});

describe('reassigning the Project Manager', () => {
  it('lets Management hand the project over with a reason; the PM role cannot', async () => {
    const { projectId } = await f.seedProject('planned');
    expect(
      await refusal(
        f.lifecycle.reassignProjectManager(projectId, {
          expectedVersion: await version(projectId),
          projectManagerUserId: f.users.otherPm,
          reason: 'Workload',
        }),
      ),
    ).toMatchObject({ status: 403 });
    f.as('management');
    const dto = await f.lifecycle.reassignProjectManager(projectId, {
      expectedVersion: await version(projectId),
      projectManagerUserId: f.users.otherPm,
      reason: 'Workload',
    });
    expect(dto.projectManagerUserId).toBe(f.users.otherPm);
    expect(dto.team.map((m) => m.userId)).toContain(f.users.otherPm);
    expect(f.notify.notifyUser).toHaveBeenCalledTimes(1);
    const audit = (await auditOf(projectId)).find((a) => a.action === 'project.pm_reassigned');
    expect(audit?.meta).toEqual({ reason: 'Workload' });
  });
});
