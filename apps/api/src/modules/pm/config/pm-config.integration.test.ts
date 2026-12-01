// Integration tests for a project's PM configuration (states, labels, cycles, saved views) through HTTP against a
// real Postgres (createTestDatabase: real migrations, the real bos_app role). The test app does not run the route
// policy, so @Can is asserted on the route metadata and every refusal below comes from the services.
// Run: pnpm --filter @bos/api exec vitest run src/modules/pm/config/pm-config.integration.test.ts
import 'reflect-metadata';

import {
  type Permission,
  PmCycleDtoSchema,
  PmLabelDtoSchema,
  PmSavedViewDtoSchema,
  PmStateDtoSchema,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Reflector } from '@nestjs/core';
import { type SQL, sql } from 'drizzle-orm';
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
  type PmSeededProject,
  type PmTestApp,
  seedPmProject,
  seedPmStaffUser,
} from '../testing/pm.fixture';
import { PmWorkItemsModule } from '../work-items/pm-work-items.module';
import {
  PmCyclesController,
  PmLabelsController,
  PmStatesController,
  PmViewsController,
} from './pm-config.controller';
import { PmConfigModule } from './pm-config.module';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let testApp: PmTestApp;
let callerState: PmCallerState;

/** `a` is the project under test; `b` another project of the same entity; `done` a completed one. */
let a: PmSeededProject;
let b: PmSeededProject;
let done: PmSeededProject;

/** PMO (grant scope all) and not on a's team. */
let pmo: Principal;
/** A second PMO, to tell the view owner rule apart from reach. */
let pmo2: Principal;
/** operations_officer (own scope) on a's team. */
let member: Principal;
/** operations_officer (own scope) on b's team only. */
let bMember: Principal;

const DISPLAY = {
  layout: 'kanban',
  groupBy: 'state',
  orderBy: 'sort_order',
  showSubItems: true,
} as const;

function api(who: Principal) {
  actAs(callerState, who);
  return request(testApp.baseUrl);
}

function base(project: PmSeededProject, what: string): string {
  return `/v1/pm/projects/${project.projectId}/${what}`;
}

function ruleOf(body: unknown): unknown {
  return (body as { error?: { details?: Record<string, unknown> } }).error?.details?.[
    PM_RULE_DETAIL
  ];
}

function inTx<T>(scope: TxScope, fn: Parameters<typeof withTx<T>>[3]): Promise<T> {
  return withTx(db, scope, systemActor('pm-config-test'), fn);
}

let nextSequenceId = 1;

/** Tests only: a work item row, archived when asked (the work-items module is another stream's). */
async function insertWorkItem(
  project: PmSeededProject,
  stateId: string,
  options: { archived?: boolean } = {},
): Promise<string> {
  const { tenantId, organizationId } = project.scope;
  const sequenceId = nextSequenceId++;
  return inTx(project.scope, async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`INSERT INTO app.pm_work_items
        (tenant_id, organization_id, project_id, sequence_id, name, state_id, archived_at)
      VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${project.projectId}::uuid, ${sequenceId},
        ${`Item ${sequenceId}`}, ${stateId}::uuid, ${options.archived === true ? sql`now()` : null})
      RETURNING id`);
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error('insertWorkItem: no id');
    return id;
  });
}

async function count(scope: TxScope, query: SQL): Promise<number> {
  const result = await inTx(scope, (tx) => tx.execute<{ n: number }>(query));
  return Number(result.rows[0]?.n);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  a = await seedPmProject(appPool, db);
  b = await seedPmProject(appPool, db, { scope: a.scope, name: 'Office move' });
  done = await seedPmProject(appPool, db, { scope: a.scope, name: 'Finished rollout' });

  // Completing a project for real needs an approved budget, five closure items and no UAT blocker
  // (projects_guard). Only the PM status rule is under test, so set it with triggers off (a superuser connection,
  // the replica role); the check constraints still hold, hence the two timestamps.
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
  } finally {
    client.release();
    await admin.end();
  }

  pmo = pmPrincipal('pmo', { scope: a.scope, userId: a.outsiderUserId });
  pmo2 = pmPrincipal('pmo', { scope: a.scope, userId: await seedPmStaffUser(appPool, a.scope) });
  member = pmPrincipal('operations_officer', { scope: a.scope, userId: a.memberUserIds[0] });
  bMember = pmPrincipal('operations_officer', { scope: a.scope, userId: b.memberUserIds[0] });

  callerState = pmCallerState(pmo);
  // The work-items routes too, to show what a label delete does to a client holding an item.
  testApp = await buildPmTestApp({
    db,
    callerState,
    imports: [PmConfigModule, PmWorkItemsModule],
  });
});

afterAll(async () => {
  await testApp?.close();
  await appPool?.end();
  await testDb?.drop();
});

describe('route metadata', () => {
  it('guards every read with pm.work_item.read and every write with its configuration permission', () => {
    const reflector = new Reflector();
    const states = PmStatesController.prototype;
    const labels = PmLabelsController.prototype;
    const cycles = PmCyclesController.prototype;
    const views = PmViewsController.prototype;
    const routes: [(...args: never[]) => unknown, Permission][] = [
      [states.list, 'pm.work_item.read'],
      [states.create, 'pm.state.write'],
      [states.update, 'pm.state.write'],
      [states.remove, 'pm.state.write'],
      [labels.list, 'pm.work_item.read'],
      [labels.create, 'pm.label.write'],
      [labels.update, 'pm.label.write'],
      [labels.remove, 'pm.label.write'],
      [cycles.list, 'pm.work_item.read'],
      [cycles.create, 'pm.cycle.write'],
      [cycles.update, 'pm.cycle.write'],
      [cycles.archive, 'pm.cycle.write'],
      [cycles.remove, 'pm.cycle.write'],
      [views.list, 'pm.work_item.read'],
      [views.get, 'pm.work_item.read'],
      [views.create, 'pm.view.write'],
      [views.update, 'pm.view.write'],
      [views.remove, 'pm.view.write'],
    ];
    for (const [route, permission] of routes) {
      expect(reflector.get(CAN_KEY, route), route.name).toBe(permission);
    }
  });
});

describe('states', () => {
  it('lists the seeded states to a team member, in sequence order', async () => {
    const res = await api(member).get(base(a, 'states'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const states = z.array(PmStateDtoSchema).parse(res.body);
    expect(states.map((s) => s.name)).toEqual([
      'Backlog',
      'Todo',
      'In Progress',
      'Done',
      'Cancelled',
    ]);
    expect(states.filter((s) => s.isDefault).map((s) => s.id)).toEqual([a.states.unstarted]);
  });

  it('lets a PMO off the team create a state after the last one, and refuses a duplicate name', async () => {
    const res = await api(pmo)
      .post(base(a, 'states'))
      .send({ name: 'QA', group: 'started', color: '#0EA5E9' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const qa = PmStateDtoSchema.parse(res.body);
    expect(qa).toMatchObject({
      name: 'QA',
      group: 'started',
      isDefault: false,
      sequence: 6 * 65535,
    });

    const dup = await api(pmo)
      .post(base(a, 'states'))
      .send({ name: 'qa', group: 'backlog', color: '#0EA5E9' });
    expect(dup.status).toBe(422);
    expect(ruleOf(dup.body)).toBe('duplicate_name');
  });

  it('moves the default flag in one request and keeps exactly one default', async () => {
    const created = await api(pmo)
      .post(base(a, 'states'))
      .send({ name: 'Ready', group: 'unstarted', color: '#6366F1' });
    const ready = PmStateDtoSchema.parse(created.body);

    const res = await api(pmo)
      .patch(`${base(a, 'states')}/${ready.id}`)
      .send({ isDefault: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(PmStateDtoSchema.parse(res.body).isDefault).toBe(true);

    const list = z.array(PmStateDtoSchema).parse((await api(pmo).get(base(a, 'states'))).body);
    expect(list.filter((s) => s.isDefault).map((s) => s.id)).toEqual([ready.id]);

    // Moving it back restores the fixture's default for the tests below.
    const back = await api(pmo)
      .patch(`${base(a, 'states')}/${a.states.unstarted}`)
      .send({ isDefault: true });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
  });

  it('refuses to delete the default state, a state an archived item still uses, and the last of a group', async () => {
    const isDefault = await api(pmo).delete(`${base(a, 'states')}/${a.states.unstarted}`);
    expect(isDefault.status).toBe(422);
    expect(ruleOf(isDefault.body)).toBe('default_state');

    const lastBacklog = await api(pmo).delete(`${base(a, 'states')}/${a.states.backlog}`);
    expect(lastBacklog.status).toBe(422);
    expect(ruleOf(lastBacklog.body)).toBe('last_state_in_group');

    const review = PmStateDtoSchema.parse(
      (
        await api(pmo)
          .post(base(a, 'states'))
          .send({ name: 'Review', group: 'started', color: '#A855F7' })
      ).body,
    );
    await insertWorkItem(a, review.id, { archived: true });
    const inUse = await api(pmo).delete(`${base(a, 'states')}/${review.id}`);
    expect(inUse.status).toBe(422);
    expect(ruleOf(inUse.body)).toBe('state_in_use');

    // An unused, non-default state with siblings in its group goes.
    const gone = await api(pmo).delete(`${base(a, 'states')}/${a.states.started}`);
    expect(gone.status, JSON.stringify(gone.body)).toBe(204);
  });

  it('refuses a team member without pm.state.write (403)', async () => {
    const res = await api(member)
      .post(base(a, 'states'))
      .send({ name: 'Blocked', group: 'started', color: '#000000' });
    expect(res.status).toBe(403);
  });
});

describe('labels', () => {
  it('nests labels, refuses a parent cycle, a foreign parent, a duplicate and deleting a parent', async () => {
    const make = async (name: string, parentId: string | null, project = a) => {
      const res = await api(pmo)
        .post(base(project, 'labels'))
        .send({ name, color: '#22C55E', parentId });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return PmLabelDtoSchema.parse(res.body);
    };
    const frontend = await make('Frontend', null);
    const forms = await make('Forms', frontend.id);
    const validation = await make('Validation', forms.id);
    expect(validation.parentId).toBe(forms.id);

    const cycle = await api(pmo)
      .patch(`${base(a, 'labels')}/${frontend.id}`)
      .send({ parentId: validation.id });
    expect(cycle.status).toBe(422);
    expect(ruleOf(cycle.body)).toBe('label_parent_cycle');

    const self = await api(pmo)
      .patch(`${base(a, 'labels')}/${frontend.id}`)
      .send({ parentId: frontend.id });
    expect(self.status).toBe(422);
    expect(ruleOf(self.body)).toBe('label_parent_cycle');

    const foreignParent = await make('Elsewhere', null, b);
    const foreign = await api(pmo)
      .post(base(a, 'labels'))
      .send({ name: 'Stray', color: '#22C55E', parentId: foreignParent.id });
    expect(foreign.status).toBe(422);
    expect(ruleOf(foreign.body)).toBe('parent_not_found');

    const dup = await api(pmo).post(base(a, 'labels')).send({ name: 'frontend', color: '#22C55E' });
    expect(dup.status).toBe(422);
    expect(ruleOf(dup.body)).toBe('duplicate_name');

    const hasChildren = await api(pmo).delete(`${base(a, 'labels')}/${frontend.id}`);
    expect(hasChildren.status).toBe(422);
    expect(ruleOf(hasChildren.body)).toBe('label_has_children');

    // A leaf goes, and takes its work-item links with it.
    const itemId = await insertWorkItem(a, a.states.unstarted);
    await inTx(a.scope, (tx) =>
      tx.execute(sql`INSERT INTO app.pm_work_item_labels
          (tenant_id, organization_id, project_id, work_item_id, label_id)
        VALUES (${a.scope.tenantId}::uuid, ${a.scope.organizationId}::uuid, ${a.projectId}::uuid,
          ${itemId}::uuid, ${validation.id}::uuid)`),
    );
    const leaf = await api(pmo).delete(`${base(a, 'labels')}/${validation.id}`);
    expect(leaf.status, JSON.stringify(leaf.body)).toBe(204);
    expect(
      await count(
        a.scope,
        sql`SELECT count(*)::int AS n FROM app.pm_work_item_labels WHERE label_id = ${validation.id}::uuid`,
      ),
    ).toBe(0);

    const moved = await api(pmo)
      .patch(`${base(a, 'labels')}/${forms.id}`)
      .send({ parentId: null, name: 'Form fields' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(PmLabelDtoSchema.parse(moved.body)).toMatchObject({
      parentId: null,
      name: 'Form fields',
    });
  });

  const label = async (name: string, parentId: string | null) => {
    const res = await api(pmo).post(base(a, 'labels')).send({ name, color: '#22C55E', parentId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return PmLabelDtoSchema.parse(res.body);
  };

  it('refuses a parent cycle named by an upper-case id (422 label_parent_cycle)', async () => {
    const infra = await label('Infra', null);
    const servers = await label('Servers', infra.id);
    const res = await api(pmo)
      .patch(`${base(a, 'labels')}/${infra.id}`)
      .send({ parentId: servers.id.toUpperCase() });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(ruleOf(res.body)).toBe('label_parent_cycle');
    expect(
      await count(
        a.scope,
        sql`SELECT count(*)::int AS n FROM app.pm_labels WHERE id = ${infra.id}::uuid AND parent_id IS NULL`,
      ),
    ).toBe(1);
  });

  it('gives each item that loses a deleted label a new version, so an edit made before is 409', async () => {
    const obsolete = await label('Obsolete', null);
    const itemId = await insertWorkItem(a, a.states.unstarted);
    await inTx(a.scope, (tx) =>
      tx.execute(sql`INSERT INTO app.pm_work_item_labels
          (tenant_id, organization_id, project_id, work_item_id, label_id)
        VALUES (${a.scope.tenantId}::uuid, ${a.scope.organizationId}::uuid, ${a.projectId}::uuid,
          ${itemId}::uuid, ${obsolete.id}::uuid)`),
    );
    const versionOf = () =>
      count(a.scope, sql`SELECT version AS n FROM app.pm_work_items WHERE id = ${itemId}::uuid`);
    const before = await versionOf();

    const removed = await api(pmo).delete(`${base(a, 'labels')}/${obsolete.id}`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(204);
    expect(await versionOf()).toBe(before + 1);

    const stale = await api(pmo)
      .patch(`${base(a, 'work-items')}/${itemId}`)
      .send({ expectedVersion: before, priority: 'high' });
    expect(stale.status, JSON.stringify(stale.body)).toBe(409);
    expect(await versionOf()).toBe(before + 1);
  });
});

describe('cycles', () => {
  it('creates a cycle owned by the caller, updates it with expectedVersion and answers a stale one with 409', async () => {
    const created = await api(pmo)
      .post(base(a, 'cycles'))
      .send({ name: 'Sprint 1', startDate: '2026-12-01', endDate: '2026-12-14' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const cycle = PmCycleDtoSchema.parse(created.body);
    expect(cycle.version).toBe(1);
    expect(
      await count(
        a.scope,
        sql`SELECT count(*)::int AS n FROM app.pm_cycles
             WHERE id = ${cycle.id}::uuid AND owned_by = ${pmo.userId}::uuid`,
      ),
    ).toBe(1);

    const renamed = await api(pmo)
      .patch(`${base(a, 'cycles')}/${cycle.id}`)
      .send({ expectedVersion: 1, name: 'Sprint 1 (holiday)' });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(PmCycleDtoSchema.parse(renamed.body)).toMatchObject({
      name: 'Sprint 1 (holiday)',
      version: 2,
    });

    const stale = await api(pmo)
      .patch(`${base(a, 'cycles')}/${cycle.id}`)
      .send({ expectedVersion: 1, name: 'Lost update' });
    expect(stale.status).toBe(409);

    // Only the end date in the body, before the stored start date.
    const backwards = await api(pmo)
      .patch(`${base(a, 'cycles')}/${cycle.id}`)
      .send({ expectedVersion: 2, endDate: '2026-11-20' });
    expect(backwards.status).toBe(422);
    expect(ruleOf(backwards.body)).toBe('cycle_dates_out_of_order');
  });

  it('archives a cycle out of the list and freezes it; deletes only an empty cycle', async () => {
    const cycle = PmCycleDtoSchema.parse(
      (await api(pmo).post(base(a, 'cycles')).send({ name: 'Sprint 2' })).body,
    );
    const staleArchive = await api(pmo)
      .post(`${base(a, 'cycles')}/${cycle.id}/archive`)
      .send({ expectedVersion: 9 });
    expect(staleArchive.status).toBe(409);

    const archived = await api(pmo)
      .post(`${base(a, 'cycles')}/${cycle.id}/archive`)
      .send({ expectedVersion: 1 });
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    expect(PmCycleDtoSchema.parse(archived.body).version).toBe(2);

    const list = z.array(PmCycleDtoSchema).parse((await api(member).get(base(a, 'cycles'))).body);
    expect(list.map((c) => c.id)).not.toContain(cycle.id);

    const frozen = await api(pmo)
      .patch(`${base(a, 'cycles')}/${cycle.id}`)
      .send({ expectedVersion: 2, name: 'Too late' });
    expect(frozen.status).toBe(422);
    expect(ruleOf(frozen.body)).toBe('cycle_archived');

    const busy = PmCycleDtoSchema.parse(
      (await api(pmo).post(base(a, 'cycles')).send({ name: 'Sprint 3' })).body,
    );
    const itemId = await insertWorkItem(a, a.states.unstarted);
    await inTx(a.scope, (tx) =>
      tx.execute(sql`INSERT INTO app.pm_cycle_work_items
          (tenant_id, organization_id, project_id, cycle_id, work_item_id)
        VALUES (${a.scope.tenantId}::uuid, ${a.scope.organizationId}::uuid, ${a.projectId}::uuid,
          ${busy.id}::uuid, ${itemId}::uuid)`),
    );
    const refused = await api(pmo).delete(`${base(a, 'cycles')}/${busy.id}`);
    expect(refused.status).toBe(422);
    expect(ruleOf(refused.body)).toBe('cycle_has_work_items');

    const empty = PmCycleDtoSchema.parse(
      (await api(pmo).post(base(a, 'cycles')).send({ name: 'Mistake' })).body,
    );
    const removed = await api(pmo).delete(`${base(a, 'cycles')}/${empty.id}`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(204);
  });
});

describe('saved views', () => {
  const create = async (who: Principal, name: string, shared: boolean) => {
    const res = await api(who)
      .post(base(a, 'views'))
      .send({ name, filters: { priority: ['high'] }, displayFilters: DISPLAY, shared });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return PmSavedViewDtoSchema.parse(res.body);
  };

  it('hides a private view from everyone but its owner (404) and shows a shared one', async () => {
    const mine = await create(pmo, 'My urgent work', false);
    const team = await create(pmo, 'Team board', true);
    expect(mine.ownerUserId).toBe(pmo.userId);

    for (const reader of [pmo2, member]) {
      const list = z
        .array(PmSavedViewDtoSchema)
        .parse((await api(reader).get(base(a, 'views'))).body);
      expect(list.map((v) => v.id)).toContain(team.id);
      expect(list.map((v) => v.id)).not.toContain(mine.id);
      expect((await api(reader).get(`${base(a, 'views')}/${mine.id}`)).status).toBe(404);
      expect((await api(reader).get(`${base(a, 'views')}/${team.id}`)).status).toBe(200);
    }
    const ownList = z
      .array(PmSavedViewDtoSchema)
      .parse((await api(pmo).get(base(a, 'views'))).body);
    expect(ownList.map((v) => v.id)).toEqual(expect.arrayContaining([mine.id, team.id]));

    const hiddenEdit = await api(pmo2)
      .patch(`${base(a, 'views')}/${mine.id}`)
      .send({ expectedVersion: 1, name: 'Peek' });
    expect(hiddenEdit.status).toBe(404);
  });

  it('lets only the owner change or delete a locked shared view (403 for another PMO)', async () => {
    const board = await create(pmo, 'Release board', true);
    const locked = await api(pmo)
      .patch(`${base(a, 'views')}/${board.id}`)
      .send({ expectedVersion: 1, isLocked: true });
    expect(locked.status, JSON.stringify(locked.body)).toBe(200);
    expect(PmSavedViewDtoSchema.parse(locked.body).version).toBe(2);

    // The same PMO edits a view of their own, so the 403 below is the owner rule, not reach.
    const own = await create(pmo2, 'Second opinion', true);
    const ownEdit = await api(pmo2)
      .patch(`${base(a, 'views')}/${own.id}`)
      .send({ expectedVersion: 1, filters: { state_group: ['started'] } });
    expect(ownEdit.status, JSON.stringify(ownEdit.body)).toBe(200);

    const edit = await api(pmo2)
      .patch(`${base(a, 'views')}/${board.id}`)
      .send({ expectedVersion: 2, name: 'Hijacked' });
    expect(edit.status).toBe(403);
    const remove = await api(pmo2).delete(`${base(a, 'views')}/${board.id}`);
    expect(remove.status).toBe(403);

    const stale = await api(pmo)
      .patch(`${base(a, 'views')}/${board.id}`)
      .send({ expectedVersion: 1, name: 'Old tab' });
    expect(stale.status).toBe(409);

    const ownerDelete = await api(pmo).delete(`${base(a, 'views')}/${board.id}`);
    expect(ownerDelete.status, JSON.stringify(ownerDelete.body)).toBe(204);
  });

  it('lets another view writer change a shared view until its owner locks it, then refuses them (403)', async () => {
    const isLocked = async (viewId: string) =>
      (
        await inTx(a.scope, (tx) =>
          tx.execute<{ is_locked: boolean }>(
            sql`SELECT is_locked FROM app.pm_saved_views WHERE id = ${viewId}::uuid`,
          ),
        )
      ).rows[0]?.is_locked;
    const board = await create(pmo, 'Sprint board', true);

    // pmo2 holds pm.view.write and reaches the project, but does not own the view.
    const teamEdit = await api(pmo2)
      .patch(`${base(a, 'views')}/${board.id}`)
      .send({ expectedVersion: 1, name: 'Sprint board (team)' });
    expect(teamEdit.status, JSON.stringify(teamEdit.body)).toBe(200);
    expect(PmSavedViewDtoSchema.parse(teamEdit.body)).toMatchObject({
      name: 'Sprint board (team)',
      version: 2,
    });

    // Locking (and sharing) stay with the owner, so a writer cannot lock the team out of a view.
    const lockByOther = await api(pmo2)
      .patch(`${base(a, 'views')}/${board.id}`)
      .send({ expectedVersion: 2, isLocked: true });
    expect(lockByOther.status, JSON.stringify(lockByOther.body)).toBe(403);
    expect(await isLocked(board.id)).toBe(false);

    const locked = await api(pmo)
      .patch(`${base(a, 'views')}/${board.id}`)
      .send({ expectedVersion: 2, isLocked: true });
    expect(locked.status, JSON.stringify(locked.body)).toBe(200);
    expect(PmSavedViewDtoSchema.parse(locked.body).version).toBe(3);
    expect(await isLocked(board.id)).toBe(true);

    // The current version, so this 403 is the lock and not a stale write.
    const lockedEdit = await api(pmo2)
      .patch(`${base(a, 'views')}/${board.id}`)
      .send({ expectedVersion: 3, name: 'Sprint board (mine)' });
    expect(lockedEdit.status, JSON.stringify(lockedEdit.body)).toBe(403);
    expect((await api(pmo2).delete(`${base(a, 'views')}/${board.id}`)).status).toBe(403);

    // An unlocked shared view can be deleted by another writer too.
    const scratch = await create(pmo, 'Scratch', true);
    expect((await api(pmo2).delete(`${base(a, 'views')}/${scratch.id}`)).status).toBe(204);
  });

  it('refuses unusable filters with 422 invalid_filter on create and update, saving nothing', async () => {
    const viewCount = () =>
      count(
        a.scope,
        sql`SELECT count(*)::int AS n FROM app.pm_saved_views WHERE project_id = ${a.projectId}::uuid`,
      );
    const before = await viewCount();
    for (const filters of [{ state: ['not-a-uuid'] }, { target_date: ['2026-01-01'] }]) {
      const res = await api(pmo)
        .post(base(a, 'views'))
        .send({ name: 'Broken', filters, displayFilters: DISPLAY, shared: true });
      expect(res.status, JSON.stringify(filters)).toBe(422);
      expect(ruleOf(res.body), JSON.stringify(filters)).toBe('invalid_filter');
    }
    expect(await viewCount()).toBe(before);

    const view = await create(pmo, 'Fine for now', true);
    const res = await api(pmo)
      .patch(`${base(a, 'views')}/${view.id}`)
      .send({ expectedVersion: 1, filters: { assignees: ['someone'] } });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(ruleOf(res.body)).toBe('invalid_filter');
    const stored = await inTx(a.scope, (tx) =>
      tx.execute<{ version: number; filters: unknown }>(
        sql`SELECT version, filters FROM app.pm_saved_views WHERE id = ${view.id}::uuid`,
      ),
    );
    expect(stored.rows).toEqual([{ version: 1, filters: { priority: ['high'] } }]);
  });
});

describe('project reach and status', () => {
  it('answers a member of another project with 404 on every read of this one, and 200 on their own', async () => {
    for (const what of ['states', 'labels', 'cycles', 'views']) {
      expect((await api(bMember).get(base(a, what))).status, what).toBe(404);
      expect((await api(bMember).get(base(b, what))).status, what).toBe(200);
    }
  });

  it('refuses every configuration write on a completed project with 422 project_read_only', async () => {
    const writes: [string, Record<string, unknown>][] = [
      ['states', { name: 'Late', group: 'started', color: '#000000' }],
      ['labels', { name: 'Late', color: '#000000' }],
      ['cycles', { name: 'Late' }],
      ['views', { name: 'Late', displayFilters: DISPLAY }],
    ];
    for (const [what, body] of writes) {
      const res = await api(pmo).post(base(done, what)).send(body);
      expect(res.status, what).toBe(422);
      expect(ruleOf(res.body), what).toBe('project_read_only');
    }
    expect((await api(pmo).get(base(done, 'states'))).status).toBe(200);
  });
});
