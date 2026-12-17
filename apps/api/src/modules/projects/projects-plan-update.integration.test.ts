// ProjectsLifecycleService.updatePlan (P5-U3, US-207) against a migrated database: the planned dates, name, scope and
// team of a Draft or Planned project are set through the API (both create paths leave the dates empty), so an
// approved change request has a planned end to move. Covers: dates then markPlanned and activate; an end before the
// start (also when only one date is sent) is 422 invalid_plan_dates; a stale version is 409; a caller without
// project.write is 403; after activation the plan is refused 409 invalid_transition (it moves only through a change
// request); the team is replaced as a whole and keeps the PM; one project.plan_updated audit row with before/after.
// User ids in another case: team members (also one with assigned work) and the PM match their stored rows, a person
// named twice in different case is 422 duplicate_team_member; reassignProjectManager to the current PM in upper case
// is 409 project_manager_unchanged; createManual accepts the sales order's customer id in upper case.
// Setup: test/projects.fixture.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { PROJECT_BUSINESS_CATEGORIES as CON_LIST } from '@bos/contracts';
import { PROJECT_BUSINESS_CATEGORIES as DB_LIST } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { lockProject } from './project-lock';
import { createProjectsFixture, type ProjectsFixture } from './test/projects.fixture';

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

const versionOf = async (projectId: string) => (await f.readProject(projectId)).version;

async function planAudits(
  projectId: string,
): Promise<{ before: Record<string, unknown>; after: Record<string, unknown> }[]> {
  const { rows } = await ownerPool.query<{
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  }>(
    `SELECT before, after FROM audit.audit_events
      WHERE entity_id = $1 AND action = 'project.plan_updated' ORDER BY occurred_at, id`,
    [projectId],
  );
  return rows;
}

async function businessAudits(
  projectId: string,
): Promise<{ action: string; before: Record<string, unknown>; after: Record<string, unknown> }[]> {
  const { rows } = await ownerPool.query<{
    action: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  }>(
    `SELECT action, before, after FROM audit.audit_events
      WHERE entity_id = $1 AND action IN ('project.type_changed', 'project.category_changed')
      ORDER BY occurred_at, id`,
    [projectId],
  );
  return rows;
}

/** The project's team rows as stored, user ids sorted. */
async function teamRows(projectId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ user_id: string }>(
    'SELECT user_id FROM app.project_team_members WHERE project_id = $1 ORDER BY user_id',
    [projectId],
  );
  return rows.map((r) => r.user_id);
}

/** One work item on the project, in its default state, assigned to `userId` (already on the team). */
async function assignWork(projectId: string, userId: string): Promise<void> {
  await f.projectTx(async (tx) => {
    await lockProject(tx, f.scope, projectId);
    await tx.execute(sql`
      WITH item AS (
        INSERT INTO app.pm_work_items (tenant_id, organization_id, project_id, sequence_id, name, state_id)
        SELECT tenant_id, organization_id, project_id, 1, 'Wire the CMS', id
          FROM app.pm_states WHERE project_id = ${projectId} AND is_default
        RETURNING tenant_id, organization_id, project_id, id
      )
      INSERT INTO app.pm_work_item_assignees (tenant_id, organization_id, project_id, work_item_id, user_id)
      SELECT tenant_id, organization_id, project_id, id, ${userId} FROM item`);
  });
}

describe('ProjectsLifecycleService.updatePlan', () => {
  it('keeps the category list of contracts and db equal', () => {
    expect([...DB_LIST]).toEqual([...CON_LIST]);
  });

  it('changes the type and category of a Draft and a Planned project, audited', async () => {
    for (const status of ['draft', 'planned'] as const) {
      const { projectId } = await f.seedProject(status);
      const before = await f.readProject(projectId);
      if (status === 'planned') {
        await f.lifecycle.updatePlan(projectId, {
          expectedVersion: before.version,
          businessCategory: 'erp',
        });
      }
      const beforeChange = await f.readProject(projectId);
      const businessCategory = status === 'draft' ? 'website' : null;
      const updated = await f.lifecycle.updatePlan(projectId, {
        expectedVersion: beforeChange.version,
        type: 'hardware',
        businessCategory,
      });
      expect(updated).toMatchObject({ type: 'hardware', businessCategory });

      const events = await businessAudits(projectId);
      const typeEvent = events.find((event) => event.action === 'project.type_changed');
      const categoryEvent = events
        .filter((event) => event.action === 'project.category_changed')
        .at(-1);
      expect(typeEvent).toMatchObject({
        before: { type: beforeChange.type },
        after: { type: 'hardware' },
      });
      expect(categoryEvent).toMatchObject({
        before: { businessCategory: status === 'draft' ? null : 'erp' },
        after: { businessCategory },
      });
    }
  });

  it('refuses a type change once the project is active (409 project_type_locked)', async () => {
    const { projectId } = await f.seedProject('active');
    const before = await f.readProject(projectId);
    expect(
      await refusal(
        f.lifecycle.updatePlan(projectId, {
          expectedVersion: before.version,
          type: 'hardware',
        }),
      ),
    ).toEqual({ status: 409, code: 'project_type_locked' });
    expect((await f.readProject(projectId)).type).toBe(before.type);

    expect(
      await refusal(
        f.lifecycle.updatePlan(projectId, {
          expectedVersion: before.version,
          type: before.type,
          name: 'Still locked',
        }),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition' });
  });

  it('leaves type and category alone when the body omits them', async () => {
    const { projectId } = await f.seedProject('draft');
    await f.lifecycle.updatePlan(projectId, {
      expectedVersion: await versionOf(projectId),
      businessCategory: 'erp',
    });
    const before = await f.readProject(projectId);
    const beforeAudits = await businessAudits(projectId);

    const updated = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: before.version,
      name: 'ERP deployment',
    });
    expect(updated).toMatchObject({ type: 'software', businessCategory: 'erp' });
    expect(await businessAudits(projectId)).toEqual(beforeAudits);
  });

  it('sets the dates on a draft, keeps them through markPlanned and activate, and audits the change', async () => {
    const { projectId } = await f.seedProject('draft');
    const planned = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: await versionOf(projectId),
      name: 'Website rebuild, phase 1',
      scope: 'Ten pages and a CMS',
      plannedStart: '2026-12-01',
      plannedEnd: '2027-01-31',
    });
    expect(planned).toMatchObject({
      status: 'draft',
      name: 'Website rebuild, phase 1',
      scope: 'Ten pages and a CMS',
      plannedStart: '2026-12-01',
      plannedEnd: '2027-01-31',
    });

    await f.lifecycle.markPlanned(projectId, { expectedVersion: planned.version });
    // Still editable while Planned: an omitted field is kept, only the end moves.
    const moved = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: await versionOf(projectId),
      plannedEnd: '2027-02-28',
    });
    expect(moved).toMatchObject({
      status: 'planned',
      name: 'Website rebuild, phase 1',
      plannedStart: '2026-12-01',
      plannedEnd: '2027-02-28',
    });

    await f.seedApprovedBaseline(projectId);
    await f.projectTx((tx) =>
      f.lifecycle.recordBaselineApproved(tx, f.scope, { projectId, at: new Date() }),
    );
    const active = await f.lifecycle.activate(projectId, {
      expectedVersion: await versionOf(projectId),
    });
    expect(active).toMatchObject({
      status: 'active',
      plannedStart: '2026-12-01',
      plannedEnd: '2027-02-28',
    });

    const audits = await planAudits(projectId);
    expect(audits).toHaveLength(2);
    expect(audits[0]?.before).toMatchObject({ plannedStart: null, plannedEnd: null });
    expect(audits[0]?.after).toMatchObject({
      name: 'Website rebuild, phase 1',
      plannedStart: '2026-12-01',
      plannedEnd: '2027-01-31',
    });
    expect(audits[1]?.before).toMatchObject({ plannedEnd: '2027-01-31' });
    expect(audits[1]?.after).toMatchObject({ plannedEnd: '2027-02-28' });
  });

  it('is 422 invalid_plan_dates for an end before the start, also against the stored start', async () => {
    const { projectId } = await f.seedProject('draft');
    // Both dates in one body (the contract refuses it too; the service must not rely on that).
    expect(
      await refusal(
        f.lifecycle.updatePlan(projectId, {
          expectedVersion: await versionOf(projectId),
          plannedStart: '2027-01-31',
          plannedEnd: '2026-12-01',
        }),
      ),
    ).toEqual({ status: 422, code: 'invalid_plan_dates' });

    await f.lifecycle.updatePlan(projectId, {
      expectedVersion: await versionOf(projectId),
      plannedStart: '2027-01-01',
    });
    // Only the end is sent: the contract cannot see the stored start, the service does.
    expect(
      await refusal(
        f.lifecycle.updatePlan(projectId, {
          expectedVersion: await versionOf(projectId),
          plannedEnd: '2026-12-31',
        }),
      ),
    ).toEqual({ status: 422, code: 'invalid_plan_dates' });
    const row = await f.readProject(projectId);
    expect({ start: row.plannedStart, end: row.plannedEnd }).toEqual({
      start: '2027-01-01',
      end: null,
    });

    // A null clears a date.
    const cleared = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: row.version,
      plannedStart: null,
    });
    expect(cleared.plannedStart).toBeNull();
  });

  it('is 409 for a stale version and changes nothing', async () => {
    const { projectId } = await f.seedProject('draft');
    const version = await versionOf(projectId);
    expect(
      await refusal(
        f.lifecycle.updatePlan(projectId, {
          expectedVersion: version + 1,
          plannedStart: '2026-12-01',
        }),
      ),
    ).toMatchObject({ status: 409 });
    const row = await f.readProject(projectId);
    expect({ version: row.version, start: row.plannedStart }).toEqual({ version, start: null });
  });

  it('is 403 for a caller without project.write and lets PMO plan the project', async () => {
    const { projectId } = await f.seedProject('draft');
    f.as('finance');
    expect(
      await refusal(
        f.lifecycle.updatePlan(projectId, {
          expectedVersion: await versionOf(projectId),
          plannedStart: '2026-12-01',
        }),
      ),
    ).toEqual({ status: 403, code: 'forbidden' });
    f.as('pmo');
    const dto = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: await versionOf(projectId),
      plannedStart: '2026-12-01',
    });
    expect(dto.plannedStart).toBe('2026-12-01');
  });

  it('refuses a plan edit after activation (409 invalid_transition): the plan then moves only through a CR', async () => {
    for (const status of ['active', 'on_hold', 'completed'] as const) {
      const { projectId } = await f.seedProject(status);
      const before = await f.readProject(projectId);
      expect(
        await refusal(
          f.lifecycle.updatePlan(projectId, {
            expectedVersion: before.version,
            plannedStart: '2026-12-01',
            plannedEnd: '2027-01-31',
          }),
        ),
      ).toEqual({ status: 409, code: 'invalid_transition' });
      const after = await f.readProject(projectId);
      expect({ version: after.version, end: after.plannedEnd }).toEqual({
        version: before.version,
        end: null,
      });
    }
  });

  it('replaces the team as a whole, keeps the Project Manager and refuses dropping them', async () => {
    const { projectId } = await f.seedProject('draft');
    const pmRow = { userId: f.users.pm, projectRole: 'Project Manager', joinedOn: '2026-12-01' };
    const engineer = { userId: f.users.otherPm, projectRole: 'Engineer', joinedOn: '2026-12-02' };
    const withTeam = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: await versionOf(projectId),
      team: [pmRow, engineer],
    });
    expect(withTeam.team).toEqual([pmRow, engineer]);

    expect(
      await refusal(
        f.lifecycle.updatePlan(projectId, {
          expectedVersion: withTeam.version,
          team: [engineer],
        }),
      ),
    ).toEqual({ status: 422, code: 'team_missing_project_manager' });

    const smaller = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: withTeam.version,
      team: [pmRow],
    });
    expect(smaller.team).toEqual([pmRow]);
    const audits = await planAudits(projectId);
    expect(audits.at(-1)?.before).toMatchObject({ team: [pmRow, engineer] });
    expect(audits.at(-1)?.after).toMatchObject({ team: [pmRow] });
  });

  it('matches team user ids in any case: the PM and an upper-case member stay, one row each', async () => {
    const { projectId } = await f.seedProject('draft');
    const pmRow = { userId: f.users.pm, projectRole: 'Project Manager', joinedOn: '2026-12-01' };
    const engineer = { userId: f.users.otherPm, projectRole: 'Engineer', joinedOn: '2026-12-02' };
    const withTeam = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: await versionOf(projectId),
      team: [pmRow, engineer],
    });

    const upper = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: withTeam.version,
      team: [
        { ...pmRow, userId: pmRow.userId.toUpperCase() },
        { ...engineer, userId: engineer.userId.toUpperCase(), projectRole: 'Lead engineer' },
      ],
    });
    expect(upper.team).toEqual([pmRow, { ...engineer, projectRole: 'Lead engineer' }]);
    expect(await teamRows(projectId)).toEqual([pmRow.userId, engineer.userId].sort());
  });

  it('keeps an upper-case member who has assigned work instead of refusing 409 team_member_assigned', async () => {
    const { projectId } = await f.seedProject('draft');
    const pmRow = { userId: f.users.pm, projectRole: 'Project Manager', joinedOn: '2026-12-01' };
    const engineer = { userId: f.users.otherPm, projectRole: 'Engineer', joinedOn: '2026-12-02' };
    const withTeam = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: await versionOf(projectId),
      team: [pmRow, engineer],
    });
    await assignWork(projectId, engineer.userId);

    const kept = await f.lifecycle.updatePlan(projectId, {
      expectedVersion: withTeam.version,
      team: [pmRow, { ...engineer, userId: engineer.userId.toUpperCase() }],
    });
    expect(kept.team).toEqual([pmRow, engineer]);
    expect(await teamRows(projectId)).toEqual([pmRow.userId, engineer.userId].sort());
  });

  it('is 422 duplicate_team_member for one person named twice in different case, and changes nothing', async () => {
    const { projectId } = await f.seedProject('draft');
    const pmRow = { userId: f.users.pm, projectRole: 'Project Manager', joinedOn: '2026-12-01' };
    const engineer = { userId: f.users.otherPm, projectRole: 'Engineer', joinedOn: '2026-12-02' };
    const version = await versionOf(projectId);
    expect(
      await refusal(
        f.lifecycle.updatePlan(projectId, {
          expectedVersion: version,
          team: [
            pmRow,
            engineer,
            { ...engineer, userId: engineer.userId.toUpperCase(), projectRole: 'Tester' },
          ],
        }),
      ),
    ).toEqual({ status: 422, code: 'duplicate_team_member' });
    expect(await versionOf(projectId)).toBe(version);
    expect(await teamRows(projectId)).toEqual([pmRow.userId]);
  });
});

describe('ProjectsLifecycleService user and party ids in another case', () => {
  it('reassignProjectManager to the current PM written in upper case is 409 project_manager_unchanged', async () => {
    const { projectId } = await f.seedProject('planned');
    const before = await f.readProject(projectId);
    f.as('pmo');
    expect(
      await refusal(
        f.lifecycle.reassignProjectManager(projectId, {
          expectedVersion: before.version,
          projectManagerUserId: f.users.pm.toUpperCase(),
          reason: 'Workload',
        }),
      ),
    ).toEqual({ status: 409, code: 'project_manager_unchanged' });
    expect(await versionOf(projectId)).toBe(before.version);
  });

  it('createManual accepts the sales order customer id written in upper case', async () => {
    const order = await f.seedConfirmedSalesOrder();
    f.as('pmo');
    const dto = await f.lifecycle.createManual(
      {
        name: `Manual ${randomUUID().slice(0, 8)}`,
        type: 'software',
        customerPartyId: order.customerPartyId.toUpperCase(),
        salesOrderId: order.salesOrderId.toUpperCase(),
        projectManagerUserId: f.users.pm.toUpperCase(),
        reason: 'Signed on paper before the CRM existed',
      },
      randomUUID(),
    );
    expect({
      customerPartyId: dto.customerPartyId,
      salesOrderId: dto.salesOrderId,
      projectManagerUserId: dto.projectManagerUserId,
      team: dto.team.map((m) => m.userId),
    }).toEqual({
      customerPartyId: order.customerPartyId,
      salesOrderId: order.salesOrderId,
      projectManagerUserId: f.users.pm,
      team: [f.users.pm],
    });
  });
});
