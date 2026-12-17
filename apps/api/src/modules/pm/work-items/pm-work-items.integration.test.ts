// Integration tests for the core work-item routes (US-209) through HTTP against a real Postgres (createTestDatabase:
// real migrations, the real bos_app role). The test app does not run the route policy, so @Can is asserted on the
// route metadata and every refusal below comes from the service. ErrorBodyFilter sends every 403 as `forbidden`, so
// a refusal is proven by the status and by reading the rows back, not by the service's own code.
// Run: pnpm --filter @bos/api exec vitest run src/modules/pm/work-items/pm-work-items.integration.test.ts
import 'reflect-metadata';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type PmWorkItemDto,
  PmWorkItemDtoSchema,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { SORT_ORDER_STEP } from '@bos/pm-core';
import { Reflector } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { CAN_KEY } from '../../../platform/authz/decorators';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { PM_RULE_DETAIL } from '../pm-errors';
import {
  actAs,
  buildPmTestApp,
  pmCallerState,
  type PmCallerState,
  pmPrincipal,
  pmPrincipalWithGrants,
  type PmSeededProject,
  type PmTestApp,
  seedPmProject,
  seedPmStaffUser,
} from '../testing/pm.fixture';
import { PmWorkItemsController } from './pm-work-items.controller';
import { PmWorkItemsModule } from './pm-work-items.module';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let testApp: PmTestApp;
let callerState: PmCallerState;

/** `a` is the project most tests use; `fresh` has no items until the parallel-create test; `done` is completed. */
let a: PmSeededProject;
let fresh: PmSeededProject;
let done: PmSeededProject;
let cancelled: PmSeededProject;
let foreign: PmSeededProject;

/** The PM of `a` (operations_head: holds write and assign at `all`, as a Project Manager's role does). */
let pm: Principal;
let freshPm: Principal;
let donePm: Principal;
/** PMO and the Founder, neither of them a's PM nor on its team. */
let pmo: Principal;
let founder: Principal;
/** operations_officer (`own` grants) on a's team. */
let member0: Principal;
let member1: Principal;
/** operations_officer of the same entity, not on a's team. */
let outsider: Principal;

function api(who: Principal) {
  actAs(callerState, who);
  return request(testApp.baseUrl);
}

function base(project: PmSeededProject, path = ''): string {
  return `/v1/pm/projects/${project.projectId}/work-items${path}`;
}

function ruleOf(body: unknown): unknown {
  return (body as { error?: { details?: Record<string, unknown> } }).error?.details?.[
    PM_RULE_DETAIL
  ];
}

function inTx<T>(scope: TxScope, fn: Parameters<typeof withTx<T>>[3]): Promise<T> {
  return withTx(db, scope, systemActor('pm-work-items-test'), fn);
}

async function itemCount(project: PmSeededProject): Promise<number> {
  const result = await inTx(project.scope, (tx) =>
    tx.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM app.pm_work_items WHERE project_id = ${project.projectId}::uuid`,
    ),
  );
  return Number(result.rows[0]?.n);
}

async function itemRow(
  project: PmSeededProject,
  id: string,
): Promise<{
  version: number;
  priority: string;
  state_id: string;
  parent_id: string | null;
  description_html: string;
}> {
  const result = await inTx(project.scope, (tx) =>
    tx.execute<{
      version: number;
      priority: string;
      state_id: string;
      parent_id: string | null;
      description_html: string;
    }>(
      sql`SELECT version, priority, state_id, parent_id, description_html FROM app.pm_work_items
          WHERE id = ${id}::uuid`,
    ),
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error(`itemRow: no work item ${id}`);
  return row;
}

async function assigneesOf(project: PmSeededProject, id: string): Promise<string[]> {
  const result = await inTx(project.scope, (tx) =>
    tx.execute<{ user_id: string }>(
      sql`SELECT user_id FROM app.pm_work_item_assignees WHERE work_item_id = ${id}::uuid`,
    ),
  );
  return result.rows.map((r) => r.user_id).sort();
}

/** POST create as `who`, expecting 201, and the parsed DTO. */
async function createItem(
  who: Principal,
  project: PmSeededProject,
  body: Record<string, unknown>,
): Promise<PmWorkItemDto> {
  const res = await api(who).post(base(project)).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return PmWorkItemDtoSchema.parse(res.body);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  a = await seedPmProject(appPool, db);
  fresh = await seedPmProject(appPool, db, { scope: a.scope, name: 'Office move' });
  done = await seedPmProject(appPool, db, { scope: a.scope, name: 'Finished rollout' });

  cancelled = await seedPmProject(appPool, db, { scope: a.scope, name: 'Cancelled rollout' });
  foreign = await seedPmProject(appPool, db);

  // Only the PM status rule is under test here, not the project lifecycle or approval engine. Seed the
  // terminal statuses with triggers off on this disposable test database, retaining their check constraints.
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  const client = await admin.connect();
  try {
    await client.query("SET session_replication_role = 'replica'");
    await client.query(
      `UPDATE app.projects
          SET status = 'completed', completed_at = now(), baseline_budget_approved_at = now()
        WHERE id = $1`,
      [done.projectId],
    );
    await client.query(
      `UPDATE app.projects
          SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'Test cancellation',
              cancel_approval_request_id = gen_random_uuid()
        WHERE id = $1`,
      [cancelled.projectId],
    );
  } finally {
    client.release();
    await admin.end();
  }

  pm = pmPrincipal('operations_head', { scope: a.scope, userId: a.pmUserId });
  freshPm = pmPrincipal('operations_head', { scope: a.scope, userId: fresh.pmUserId });
  donePm = pmPrincipal('operations_head', { scope: a.scope, userId: done.pmUserId });
  pmo = pmPrincipal('pmo', { scope: a.scope, userId: await seedPmStaffUser(appPool, a.scope) });
  founder = pmPrincipal('founder', {
    scope: a.scope,
    userId: await seedPmStaffUser(appPool, a.scope),
  });
  member0 = pmPrincipal('operations_officer', { scope: a.scope, userId: a.memberUserIds[0] });
  member1 = pmPrincipal('operations_officer', { scope: a.scope, userId: a.memberUserIds[1] });
  outsider = pmPrincipal('operations_officer', { scope: a.scope, userId: a.outsiderUserId });

  callerState = pmCallerState(pm);
  testApp = await buildPmTestApp({ db, callerState, imports: [PmWorkItemsModule] });
});

afterAll(async () => {
  await testApp?.close();
  await appPool?.end();
  await testDb?.drop();
});

describe('route metadata', () => {
  it('guards reads with read, create and archive with write, PATCH with progress and assign with assign', () => {
    const reflector = new Reflector();
    const routes = PmWorkItemsController.prototype;
    const expected: [(...args: never[]) => unknown, Permission][] = [
      [routes.list, 'pm.work_item.read'],
      [routes.getOne, 'pm.work_item.read'],
      [routes.create, 'pm.work_item.write'],
      [routes.update, 'pm.work_item.progress'],
      [routes.assign, 'pm.work_item.assign'],
      [routes.archive, 'pm.work_item.write'],
    ];
    for (const [route, permission] of expected) {
      expect(reflector.get(CAN_KEY, route), route.name).toBe(permission);
    }
  });
});

describe('create', () => {
  it('gives 10 parallel creates by the PM the sequence ids 1..10 and increasing sort orders', async () => {
    expect(await itemCount(fresh)).toBe(0);
    actAs(callerState, freshPm);
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        request(testApp.baseUrl)
          .post(base(fresh))
          .send({ name: `Parallel ${i + 1}` }),
      ),
    );
    for (const res of responses) expect(res.status, JSON.stringify(res.body)).toBe(201);
    const dtos = responses.map((res) => PmWorkItemDtoSchema.parse(res.body));
    expect(dtos.map((d) => d.sequenceId).sort((x, y) => x - y)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    );

    const rows = await inTx(fresh.scope, (tx) =>
      tx.execute<{ sequence_id: number; sort_order: number; state_id: string }>(
        sql`SELECT sequence_id, sort_order, state_id FROM app.pm_work_items
            WHERE project_id = ${fresh.projectId}::uuid ORDER BY sequence_id`,
      ),
    );
    expect(rows.rows.map((r) => Number(r.sequence_id))).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    );
    // No sortOrder in the body: each item goes after the last one of its state, so the column grows with the
    // sequence (the column default would give all ten the same value).
    const orders = rows.rows.map((r) => Number(r.sort_order));
    expect(orders[0]).toBe(SORT_ORDER_STEP);
    for (let i = 1; i < orders.length; i += 1) {
      expect(orders[i], `sort order of item ${i + 1}`).toBeGreaterThan(orders[i - 1] as number);
    }
    // No stateId in the body: every item lands in the project's default state, Todo (group unstarted).
    expect(new Set(rows.rows.map((r) => r.state_id))).toEqual(new Set([fresh.states.unstarted]));
  });

  it("puts an item in the project's default state (Todo) with no completion time", async () => {
    const dto = await createItem(pm, a, { name: 'Draft the sitemap' });
    expect(dto.stateId).toBe(a.states.unstarted);
    expect(dto.completedAt).toBeNull();
    expect(dto.assigneeUserIds).toEqual([]);
    expect(dto.projectId).toBe(a.projectId);
  });

  it('lets a PMO and a Founder off the team create and supply team assignees', async () => {
    for (const who of [pmo, founder]) {
      const dto = await createItem(who, a, {
        name: 'New project work',
        assigneeUserIds: [a.memberUserIds[0]],
      });
      expect(dto.assigneeUserIds).toEqual([a.memberUserIds[0]]);
      const read = await api(who).get(base(a, `/${dto.id}`));
      expect(read.status).toBe(200);
      expect(PmWorkItemDtoSchema.parse(read.body).id).toBe(dto.id);
    }
  });

  it('lets a team member with own write reach create unassigned work, without changing own read visibility', async () => {
    const writer = pmPrincipalWithGrants(
      [
        ['pm.work_item.read', 'own'],
        ['pm.work_item.write', 'own'],
      ],
      { scope: a.scope, userId: a.memberUserIds[0] },
    );
    const assignedParent = await createItem(pm, a, {
      name: 'Assigned parent',
      assigneeUserIds: [writer.userId],
    });
    const dto = await createItem(writer, a, {
      name: 'Member sub-item',
      parentId: assignedParent.id,
    });
    expect(dto.assigneeUserIds).toEqual([]);
    expect(dto.parentId).toBe(assignedParent.id);
    expect(await itemRow(a, dto.id)).toMatchObject({ parent_id: assignedParent.id });
    // Own read is assignment-based, not creator-based; creating does not grant additional read access.
    expect((await api(writer).get(base(a, `/${dto.id}`))).status).toBe(404);
    const list = await api(writer).get(base(a));
    expect(list.status).toBe(200);
    expect(
      z
        .array(PmWorkItemDtoSchema)
        .parse(list.body)
        .map((item) => item.id),
    ).not.toContain(dto.id);
    expect((await api(pm).get(base(a, `/${dto.id}`))).status).toBe(200);
  });

  it('rejects creation without write permission, even by the assigned PM', async () => {
    const pmWithoutWrite = pmPrincipal('operations_officer', {
      scope: a.scope,
      userId: a.pmUserId,
    });
    const before = await itemCount(a);
    for (const who of [member0, pmWithoutWrite]) {
      const res = await api(who).post(base(a)).send({ name: 'Forbidden' });
      expect(res.status).toBe(403);
    }
    expect(await itemCount(a)).toBe(before);
  });

  it('rejects own writers off the team and all writers from another tenant', async () => {
    const narrowWriter = pmPrincipalWithGrants([['pm.work_item.write', 'own']], {
      scope: a.scope,
      userId: outsider.userId,
    });
    const before = await itemCount(a);
    expect((await api(narrowWriter).post(base(a)).send({ name: 'Forbidden' })).status).toBe(403);
    expect((await api(founder).post(base(foreign)).send({ name: 'Forbidden' })).status).toBe(404);
    expect(await itemCount(a)).toBe(before);
    expect(await itemCount(foreign)).toBe(0);
  });

  it('requires assign permission and project reach when creating with assignees', async () => {
    const withoutAssign = pmPrincipalWithGrants([['pm.work_item.write', 'own']], {
      scope: a.scope,
      userId: member0.userId,
    });
    const narrowAssign = pmPrincipalWithGrants(
      [
        ['pm.work_item.write', 'all'],
        ['pm.work_item.assign', 'own'],
      ],
      { scope: a.scope, userId: outsider.userId },
    );
    const before = await itemCount(a);
    for (const who of [withoutAssign, narrowAssign]) {
      const res = await api(who)
        .post(base(a))
        .send({
          name: 'Forbidden assignment',
          assigneeUserIds: [a.memberUserIds[0]],
        });
      expect(res.status).toBe(403);
    }
    expect(await itemCount(a)).toBe(before);
  });

  it('refuses a create naming an assignee off the team with 422 assignee_not_team_member', async () => {
    const before = await itemCount(a);
    const res = await api(founder)
      .post(base(a))
      .send({ name: 'Outsider work', assigneeUserIds: [a.outsiderUserId] });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(ruleOf(res.body)).toBe('assignee_not_team_member');
    expect(await itemCount(a)).toBe(before);
  });

  it('refuses writers on completed and cancelled projects with 422 project_read_only', async () => {
    for (const project of [done, cancelled]) {
      const before = await itemCount(project);
      const res = await api(founder).post(base(project)).send({ name: 'Too late' });
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(ruleOf(res.body)).toBe('project_read_only');
      expect(await itemCount(project)).toBe(before);
    }
    const res = await api(donePm).post(base(done)).send({ name: 'Too late' });
    expect(res.status).toBe(422);
    expect(ruleOf(res.body)).toBe('project_read_only');
  });
});

describe('assign', () => {
  it('refuses a PMO and a Founder who are not the PM with 403, and writes no assignee', async () => {
    const item = await createItem(pm, a, { name: 'Wireframes' });
    for (const who of [pmo, founder]) {
      const res = await api(who)
        .post(base(a, `/${item.id}/assign`))
        .send({ expectedVersion: item.version, assigneeUserIds: [a.memberUserIds[0]] });
      expect(res.status, JSON.stringify(res.body)).toBe(403);
    }
    expect(await assigneesOf(a, item.id)).toEqual([]);
    expect((await itemRow(a, item.id)).version).toBe(item.version);
  });

  it('refuses an outsider with 422 assignee_not_team_member and assigns team members', async () => {
    const item = await createItem(pm, a, { name: 'Content migration' });
    const refused = await api(pm)
      .post(base(a, `/${item.id}/assign`))
      .send({ expectedVersion: item.version, assigneeUserIds: [a.outsiderUserId] });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(ruleOf(refused.body)).toBe('assignee_not_team_member');
    expect(await assigneesOf(a, item.id)).toEqual([]);

    const res = await api(pm)
      .post(base(a, `/${item.id}/assign`))
      .send({ expectedVersion: item.version, assigneeUserIds: [...a.memberUserIds] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const dto = PmWorkItemDtoSchema.parse(res.body);
    expect([...dto.assigneeUserIds].sort()).toEqual([...a.memberUserIds].sort());
    expect(dto.version).toBe(item.version + 1);
    expect(await assigneesOf(a, item.id)).toEqual([...a.memberUserIds].sort());
  });
});

describe('PATCH', () => {
  it('lets an assignee member change the state and the description', async () => {
    const item = await createItem(pm, a, {
      name: 'Build the header',
      assigneeUserIds: [a.memberUserIds[0]],
    });
    expect(item.assigneeUserIds).toEqual([a.memberUserIds[0]]);
    const res = await api(member0)
      .patch(base(a, `/${item.id}`))
      .send({
        expectedVersion: item.version,
        stateId: a.states.started,
        descriptionHtml: '<p>Logo and nav done</p>',
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const dto = PmWorkItemDtoSchema.parse(res.body);
    expect(dto.stateId).toBe(a.states.started);
    expect(dto.descriptionHtml).toBe('<p>Logo and nav done</p>');
    expect(dto.version).toBe(item.version + 1);
    const row = await itemRow(a, item.id);
    expect(row.state_id).toBe(a.states.started);
    expect(row.description_html).toBe('<p>Logo and nav done</p>');
  });

  it('answers a team member who is not an assignee with 404 (their own read grant hides the item)', async () => {
    const item = await createItem(pm, a, {
      name: 'Build the footer',
      assigneeUserIds: [a.memberUserIds[0]],
    });
    const res = await api(member1)
      .patch(base(a, `/${item.id}`))
      .send({ expectedVersion: item.version, stateId: a.states.started });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    const row = await itemRow(a, item.id);
    expect(row.state_id).toBe(a.states.unstarted);
    expect(row.version).toBe(item.version);
  });

  it('refuses an assignee changing the priority with 403', async () => {
    const item = await createItem(pm, a, {
      name: 'Contact form',
      priority: 'low',
      assigneeUserIds: [a.memberUserIds[0]],
    });
    const res = await api(member0)
      .patch(base(a, `/${item.id}`))
      .send({ expectedVersion: item.version, stateId: a.states.started, priority: 'urgent' });
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    const row = await itemRow(a, item.id);
    expect(row.priority).toBe('low');
    expect(row.state_id).toBe(a.states.unstarted);
    expect(row.version).toBe(item.version);
  });

  it('limits a PM without the write grant to progress: 403 on a priority change, 200 on a state change', async () => {
    // THE PM by user id, but with a team member's grants (progress, no write): being the PM is not a write grant.
    const pmWithoutWrite = pmPrincipal('operations_officer', {
      scope: a.scope,
      userId: a.pmUserId,
    });
    expect(DEFAULT_ROLE_PERMISSIONS.operations_officer['pm.work_item.write']).toBeUndefined();
    expect(DEFAULT_ROLE_PERMISSIONS.operations_officer['pm.work_item.progress']).toBeDefined();
    const item = await createItem(pm, a, { name: 'Privacy page', priority: 'low' });

    const refused = await api(pmWithoutWrite)
      .patch(base(a, `/${item.id}`))
      .send({ expectedVersion: item.version, priority: 'urgent' });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect((refused.body as { error?: { reason?: unknown } }).error?.reason).toBe('no_permission');
    expect(await itemRow(a, item.id)).toMatchObject({ priority: 'low', version: item.version });

    const progressed = await api(pmWithoutWrite)
      .patch(base(a, `/${item.id}`))
      .send({ expectedVersion: item.version, stateId: a.states.started });
    expect(progressed.status, JSON.stringify(progressed.body)).toBe(200);
    expect(PmWorkItemDtoSchema.parse(progressed.body)).toMatchObject({
      stateId: a.states.started,
      priority: 'low',
      version: item.version + 1,
    });
  });

  it('answers the PM with 409 on a stale expectedVersion', async () => {
    const item = await createItem(pm, a, { name: 'Analytics' });
    const first = await api(pm)
      .patch(base(a, `/${item.id}`))
      .send({ expectedVersion: item.version, priority: 'high' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(PmWorkItemDtoSchema.parse(first.body).version).toBe(item.version + 1);

    const stale = await api(pm)
      .patch(base(a, `/${item.id}`))
      .send({ expectedVersion: item.version, priority: 'low' });
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
    const row = await itemRow(a, item.id);
    expect(row.priority).toBe('high');
    expect(row.version).toBe(item.version + 1);
  });

  it("refuses a parent that is the item's own child with 422 parent_loop", async () => {
    const parent = await createItem(pm, a, { name: 'Launch' });
    const child = await createItem(pm, a, { name: 'DNS cutover', parentId: parent.id });
    expect(child.parentId).toBe(parent.id);

    const res = await api(pm)
      .patch(base(a, `/${parent.id}`))
      .send({ expectedVersion: parent.version, parentId: child.id });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(ruleOf(res.body)).toBe('parent_loop');
    expect((await itemRow(a, parent.id)).parent_id).toBeNull();
  });

  it('refuses a parent whose own ancestry already loops with 422 parent_loop', async () => {
    // No constraint forbids a loop longer than a self link, so one can already be in the data: X -> Y -> X.
    const x = await createItem(pm, a, { name: 'Loop X' });
    const y = await createItem(pm, a, { name: 'Loop Y', parentId: x.id });
    await inTx(a.scope, (tx) =>
      tx.execute(
        sql`UPDATE app.pm_work_items SET parent_id = ${y.id}::uuid WHERE id = ${x.id}::uuid`,
      ),
    );
    const c = await createItem(pm, a, { name: 'Under the loop' });
    try {
      const res = await api(pm)
        .patch(base(a, `/${c.id}`))
        .send({ expectedVersion: c.version, parentId: x.id });
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(ruleOf(res.body)).toBe('parent_loop');
      expect(await itemRow(a, c.id)).toMatchObject({ parent_id: null, version: c.version });
    } finally {
      await inTx(a.scope, (tx) =>
        tx.execute(sql`UPDATE app.pm_work_items SET parent_id = NULL WHERE id = ${x.id}::uuid`),
      );
    }
  });

  it('refuses a create under a parent whose ancestry already loops with 422 parent_loop', async () => {
    // The same planted loop as above, X -> Y -> X, but the new item is created under X rather than moved there.
    const x = await createItem(pm, a, { name: 'Create loop X' });
    const y = await createItem(pm, a, { name: 'Create loop Y', parentId: x.id });
    await inTx(a.scope, (tx) =>
      tx.execute(
        sql`UPDATE app.pm_work_items SET parent_id = ${y.id}::uuid WHERE id = ${x.id}::uuid`,
      ),
    );
    try {
      const before = await itemCount(a);
      const res = await api(pm).post(base(a)).send({ name: 'Under the loop', parentId: x.id });
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(ruleOf(res.body)).toBe('parent_loop');
      expect(await itemCount(a)).toBe(before);
    } finally {
      await inTx(a.scope, (tx) =>
        tx.execute(sql`UPDATE app.pm_work_items SET parent_id = NULL WHERE id = ${x.id}::uuid`),
      );
    }
  });
});

describe('the item read rule on writes', () => {
  it('answers a project writer with a narrow read grant 404 on PATCH and archive of an item not assigned to them', async () => {
    // Write reach on the project (a team member with `own` write), but reads only at `own`: one assigned to them.
    const writer = pmPrincipalWithGrants(
      [
        ['pm.work_item.read', 'own'],
        ['pm.work_item.progress', 'own'],
        ['pm.work_item.write', 'own'],
      ],
      { scope: a.scope, userId: a.memberUserIds[1] },
    );
    const hidden = await createItem(pm, a, {
      name: 'Not theirs',
      priority: 'low',
      assigneeUserIds: [a.memberUserIds[0]],
    });
    const archivedOf = async (id: string) =>
      (
        await inTx(a.scope, (tx) =>
          tx.execute<{ archived: boolean }>(
            sql`SELECT archived_at IS NOT NULL AS archived FROM app.pm_work_items WHERE id = ${id}::uuid`,
          ),
        )
      ).rows[0]?.archived;

    const patched = await api(writer)
      .patch(base(a, `/${hidden.id}`))
      .send({ expectedVersion: hidden.version, priority: 'urgent' });
    expect(patched.status, JSON.stringify(patched.body)).toBe(404);
    const archived = await api(writer).post(base(a, `/${hidden.id}/archive`));
    expect(archived.status, JSON.stringify(archived.body)).toBe(404);
    expect(await itemRow(a, hidden.id)).toMatchObject({
      priority: 'low',
      version: hidden.version,
    });
    expect(await archivedOf(hidden.id)).toBe(false);

    // The same caller still writes an item assigned to them, so the 404 above is the read rule, not the grants.
    const theirs = await createItem(pm, a, {
      name: 'Theirs',
      priority: 'low',
      assigneeUserIds: [a.memberUserIds[1]],
    });
    const own = await api(writer)
      .patch(base(a, `/${theirs.id}`))
      .send({ expectedVersion: theirs.version, priority: 'urgent' });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(PmWorkItemDtoSchema.parse(own.body)).toMatchObject({
      priority: 'urgent',
      version: theirs.version + 1,
    });
  });
});

describe('list, read and archive', () => {
  it('leaves an archived item out of the list unless includeArchived=true', async () => {
    const item = await createItem(pm, a, { name: 'Old idea' });
    const archived = await api(pm).post(base(a, `/${item.id}/archive`));
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    PmWorkItemDtoSchema.parse(archived.body);

    const live = await api(pm).get(base(a));
    expect(live.status, JSON.stringify(live.body)).toBe(200);
    const liveIds = z
      .array(PmWorkItemDtoSchema)
      .parse(live.body)
      .map((d) => d.id);
    expect(liveIds.length).toBeGreaterThan(0);
    expect(liveIds).not.toContain(item.id);

    const all = await api(pm).get(base(a)).query({ includeArchived: 'true' });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    const allIds = z
      .array(PmWorkItemDtoSchema)
      .parse(all.body)
      .map((d) => d.id);
    expect(allIds).toContain(item.id);
    expect(allIds.length).toBe(liveIds.length + 1);

    const one = await api(pm).get(base(a, `/${item.id}`));
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(PmWorkItemDtoSchema.parse(one.body).id).toBe(item.id);
  });

  it('lists the items in sort order to a team member', async () => {
    const res = await api(member0).get(base(a));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const orders = z
      .array(PmWorkItemDtoSchema)
      .parse(res.body)
      .map((d) => d.sortOrder);
    expect(orders.length).toBeGreaterThan(0);
    expect(orders).toEqual([...orders].sort((x, y) => x - y));
  });

  it('answers a member-grant caller who is not on the team with 404', async () => {
    const item = await createItem(pm, a, { name: 'Hidden' });
    const list = await api(outsider).get(base(a));
    expect(list.status, JSON.stringify(list.body)).toBe(404);
    const one = await api(outsider).get(base(a, `/${item.id}`));
    expect(one.status, JSON.stringify(one.body)).toBe(404);
  });
});
