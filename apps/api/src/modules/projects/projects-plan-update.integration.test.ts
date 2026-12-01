// ProjectsLifecycleService.updatePlan (P5-U3, US-207) against a migrated database: the planned dates, name, scope and
// team of a Draft or Planned project are set through the API (both create paths leave the dates empty), so an
// approved change request has a planned end to move. Covers: dates then markPlanned and activate; an end before the
// start (also when only one date is sent) is 422 invalid_plan_dates; a stale version is 409; a caller without
// project.write is 403; after activation the plan is refused 409 invalid_transition (it moves only through a change
// request); the team is replaced as a whole and keeps the PM; one project.plan_updated audit row with before/after.
// Setup: projects.test-fixture.ts.
import 'reflect-metadata';

import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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

describe('ProjectsLifecycleService.updatePlan', () => {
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
});
