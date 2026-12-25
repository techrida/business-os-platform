// Integration tests for a work item's activity (Kanban move, progress, relations, internal comments) and for the
// filtered reads (the list route's `filters` and a saved view's items), through HTTP against a real Postgres
// (createTestDatabase: real migrations, the real bos_app role). Items are seeded through the API as the PM. The test
// app does not run the route policy, so @Can is asserted on the route metadata and every refusal below comes from
// the services. ErrorBodyFilter sends every 403 as `forbidden`, so 403s are asserted by status.
// Run: pnpm --filter @bos/api exec vitest run src/modules/pm/work-items/pm-work-items-activity.integration.test.ts
import 'reflect-metadata';

import {
  type Permission,
  type PmWorkItemDto,
  DocumentVersionDtoSchema,
  PmWorkItemDtoSchema,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { rebalanceSortOrders, SORT_ORDER_STEP } from '@bos/pm-core';
import { Reflector } from '@nestjs/core';
import { type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg, { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { CAN_KEY } from '../../../platform/authz/decorators';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import {
  PM_WORK_ITEM_OWNER_TYPE,
  PROJECT_SHARED_DOCUMENT_OWNER_TYPE,
} from '../milestones/shared-documents/pm-document-owner.policies';
import {
  addPmDocumentVersion,
  removePmDocument,
  seedPmDocument,
} from '../milestones/testing/pm-documents.seed';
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
} from '../testing/pm.fixture';
import {
  PmWorkItemActivityController,
  PmWorkItemViewsController,
} from './pm-work-item-activity.controller';
import { PmWorkItemsModule } from './pm-work-items.module';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let testApp: PmTestApp;
let callerState: PmCallerState;

/** `k` for the Kanban moves, `f` for the filters and views, `a` for progress, relations and comments. */
let k: PmSeededProject;
let f: PmSeededProject;
let a: PmSeededProject;

const DISPLAY = {
  layout: 'kanban',
  groupBy: 'state',
  orderBy: 'sort_order',
  showSubItems: true,
} as const;

const CommentSchema = z.strictObject({
  id: z.string(),
  workItemId: z.string(),
  authorUserId: z.string(),
  commentHtml: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const RelationSchema = z.strictObject({
  id: z.string(),
  workItemId: z.string(),
  relatedWorkItemId: z.string(),
  relationType: z.string(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
});

const WorkItemDocumentSchema = z.strictObject({
  id: z.string(),
  ownerType: z.string(),
  ownerId: z.string(),
  currentVersionId: z.string().nullable(),
  createdAt: z.string(),
  versions: z.array(DocumentVersionDtoSchema.strict()),
});

/** The project's PM. PMO grants so the PM role's assign grant is present; the user id is what makes them THE PM. */
function pmOf(project: PmSeededProject): Principal {
  return pmPrincipal('pmo', { scope: project.scope, userId: project.pmUserId });
}

/** operations_officer (own scope) on the project's team: progress only, no write. */
function memberOf(project: PmSeededProject, index: 0 | 1): Principal {
  return pmPrincipal('operations_officer', {
    scope: project.scope,
    userId: project.memberUserIds[index],
  });
}

/** operations_officer (own scope) on the same tenant but not on the project's team. */
function outsiderOf(project: PmSeededProject): Principal {
  return pmPrincipal('operations_officer', {
    scope: project.scope,
    userId: project.outsiderUserId,
  });
}

function api(who: Principal) {
  actAs(callerState, who);
  return request(testApp.baseUrl);
}

function items(project: PmSeededProject, suffix = ''): string {
  return `/v1/pm/projects/${project.projectId}/work-items${suffix}`;
}

function ruleOf(body: unknown): unknown {
  return (body as { error?: { details?: Record<string, unknown> } }).error?.details?.[
    PM_RULE_DETAIL
  ];
}

function inTx<T>(scope: TxScope, fn: Parameters<typeof withTx<T>>[3]): Promise<T> {
  return withTx(db, scope, systemActor('pm-work-items-activity-test'), fn);
}

async function count(scope: TxScope, query: SQL): Promise<number> {
  const result = await inTx(scope, (tx) => tx.execute<{ n: number }>(query));
  return Number(result.rows[0]?.n);
}

async function createItem(
  project: PmSeededProject,
  body: Record<string, unknown>,
): Promise<PmWorkItemDto> {
  const res = await api(pmOf(project)).post(items(project)).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return PmWorkItemDtoSchema.parse(res.body);
}

async function list(
  project: PmSeededProject,
  who: Principal,
  filters?: unknown,
): Promise<PmWorkItemDto[]> {
  const req = api(who).get(items(project));
  const res =
    filters === undefined ? await req : await req.query({ filters: JSON.stringify(filters) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return z.array(PmWorkItemDtoSchema).parse(res.body);
}

function sortedIds(dtos: readonly { id: string }[]): string[] {
  return dtos.map((d) => d.id).sort();
}

/** Tests only: labels belong to the configuration stream, so they are inserted directly. */
async function insertLabel(project: PmSeededProject, name: string): Promise<string> {
  const { tenantId, organizationId } = project.scope;
  const result = await inTx(project.scope, (tx) =>
    tx.execute<{ id: string }>(sql`INSERT INTO app.pm_labels
        (tenant_id, organization_id, project_id, name, color)
      VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${project.projectId}::uuid, ${name}, '#22C55E')
      RETURNING id`),
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('insertLabel: no id');
  return id;
}

/** Tests only: saved views belong to the configuration stream, so they are inserted directly. */
async function insertView(
  project: PmSeededProject,
  options: { ownerUserId: string; shared: boolean; filters: Record<string, string[]> },
): Promise<string> {
  const { tenantId, organizationId } = project.scope;
  const result = await inTx(project.scope, (tx) =>
    tx.execute<{ id: string }>(sql`INSERT INTO app.pm_saved_views
        (tenant_id, organization_id, project_id, name, filters, display_filters, shared, owned_by)
      VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${project.projectId}::uuid, 'A view',
        ${JSON.stringify(options.filters)}::jsonb, ${JSON.stringify(DISPLAY)}::jsonb, ${options.shared},
        ${options.ownerUserId}::uuid)
      RETURNING id`),
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('insertView: no id');
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });
  k = await seedPmProject(appPool, db, { name: 'Kanban' });
  f = await seedPmProject(appPool, db, { scope: k.scope, name: 'Filters' });
  a = await seedPmProject(appPool, db, { scope: k.scope, name: 'Activity' });
  callerState = pmCallerState(pmOf(k));
  testApp = await buildPmTestApp({ db, callerState, imports: [PmWorkItemsModule] });
});

afterAll(async () => {
  await testApp?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('route metadata', () => {
  it('guards progress and comment writes with progress, relations with write, move and reads with read', () => {
    const reflector = new Reflector();
    const activity = PmWorkItemActivityController.prototype;
    const views = PmWorkItemViewsController.prototype;
    const routes: [(...args: never[]) => unknown, Permission][] = [
      [activity.progress, 'pm.work_item.progress'],
      [activity.move, 'pm.work_item.read'],
      [activity.setRelation, 'pm.work_item.write'],
      [activity.removeRelation, 'pm.work_item.write'],
      [activity.listComments, 'pm.work_item.read'],
      [activity.listDocuments, 'pm.work_item.read'],
      [activity.listRelations, 'pm.work_item.read'],
      [activity.addComment, 'pm.work_item.progress'],
      [activity.deleteComment, 'pm.work_item.progress'],
      [views.list, 'pm.work_item.read'],
    ];
    for (const [route, permission] of routes) {
      expect(reflector.get(CAN_KEY, route), route.name).toBe(permission);
    }
  });
});

describe('(d) Kanban move', () => {
  it('stores the posted sort order and state, sets completed_at entering completed and clears it leaving', async () => {
    const pm = pmOf(k);
    const x = await createItem(k, { name: 'X', stateId: k.states.started });
    const y = await createItem(k, { name: 'Y', stateId: k.states.started });
    const z1 = await createItem(k, { name: 'Z', stateId: k.states.started });
    expect([x.sortOrder, y.sortOrder, z1.sortOrder]).toEqual([
      SORT_ORDER_STEP,
      2 * SORT_ORDER_STEP,
      3 * SORT_ORDER_STEP,
    ]);

    const done = await api(pm)
      .post(items(k, `/${x.id}/move`))
      .send({ expectedVersion: x.version, stateId: k.states.completed, sortOrder: 1000.5 });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const moved = PmWorkItemDtoSchema.parse(done.body);
    expect(moved.stateId).toBe(k.states.completed);
    expect(moved.sortOrder).toBe(1000.5);
    expect(moved.completedAt).not.toBeNull();
    expect(moved.version).toBe(x.version + 1);

    const between = (y.sortOrder + z1.sortOrder) / 2;
    const back = await api(pm)
      .post(items(k, `/${x.id}/move`))
      .send({ expectedVersion: moved.version, stateId: k.states.started, sortOrder: between });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const reopened = PmWorkItemDtoSchema.parse(back.body);
    expect(reopened.stateId).toBe(k.states.started);
    expect(reopened.sortOrder).toBe(between);
    expect(reopened.completedAt).toBeNull();

    // Read back: the column is Y, X, Z, and no tie means nobody else was renumbered.
    const column = (await list(k, pm)).filter((i) => i.stateId === k.states.started);
    expect(column.map((i) => i.id)).toEqual([y.id, x.id, z1.id]);
    expect(column.find((i) => i.id === y.id)?.version).toBe(y.version);
    expect(column.find((i) => i.id === z1.id)?.version).toBe(z1.version);
  });

  it('puts a card that ties with another just before it, in the gap, renumbering nobody', async () => {
    const pm = pmOf(k);
    const p = await createItem(k, { name: 'P', stateId: k.states.backlog });
    const q = await createItem(k, { name: 'Q', stateId: k.states.backlog });
    const r = await createItem(k, { name: 'R', stateId: k.states.cancelled });

    const res = await api(pm)
      .post(items(k, `/${r.id}/move`))
      .send({ expectedVersion: r.version, stateId: k.states.backlog, sortOrder: q.sortOrder });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const moved = PmWorkItemDtoSchema.parse(res.body);
    expect(moved.version).toBe(r.version + 1);
    expect(moved.sortOrder).toBeGreaterThan(p.sortOrder);
    expect(moved.sortOrder).toBeLessThan(q.sortOrder);

    const column = (await list(k, pm)).filter((i) => i.stateId === k.states.backlog);
    expect(column.map((i) => i.id)).toEqual([p.id, r.id, q.id]);
    expect(column.map((i) => i.version)).toEqual([p.version, moved.version, q.version]);
  });

  it('answers a stale version with 409 and someone off the team with 403, changing nothing', async () => {
    const item = await createItem(k, { name: 'Stale', stateId: k.states.unstarted });
    const stale = await api(pmOf(k))
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version + 1, sortOrder: 5 });
    expect(stale.status).toBe(409);
    const outsider = await api(outsiderOf(k))
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, sortOrder: 5 });
    expect(outsider.status).toBe(403);
    const after = (await list(k, pmOf(k))).find((i) => i.id === item.id);
    expect(after?.sortOrder).toBe(item.sortOrder);
    expect(after?.version).toBe(item.version);
  });
});

describe('(d3) Kanban column ordering', () => {
  /** A project of its own per case, so cards seeded at the ordering limits never reach another case's column. */
  let o: PmSeededProject;
  beforeEach(async () => {
    o = await seedPmProject(appPool, db, { scope: k.scope, name: 'Ordering' });
  });

  /** Tests only: a column of `orders.length` cards in `stateId`, inserted directly so any sort order can be set up. */
  async function seedColumn(stateId: string, orders: readonly number[]): Promise<PmWorkItemDto[]> {
    const { tenantId, organizationId } = o.scope;
    const ids: string[] = [];
    for (const sortOrder of orders) {
      const result = await inTx(o.scope, (tx) =>
        tx.execute<{ id: string }>(sql`INSERT INTO app.pm_work_items
            (tenant_id, organization_id, project_id, sequence_id, name, state_id, sort_order)
          SELECT ${tenantId}::uuid, ${organizationId}::uuid, ${o.projectId}::uuid,
            COALESCE(MAX(sequence_id), 0) + 1, 'Card', ${stateId}::uuid, ${sortOrder}::float8
          FROM app.pm_work_items WHERE project_id = ${o.projectId}::uuid
          RETURNING id`),
      );
      ids.push(result.rows[0]!.id);
    }
    const all = await list(o, pmOf(o));
    return ids.map((id) => all.find((i) => i.id === id)!);
  }

  async function column(stateId: string): Promise<PmWorkItemDto[]> {
    return (await list(o, pmOf(o))).filter((i) => i.stateId === stateId);
  }

  /** The most rows any one SELECT on pm_work_items returned while `fn` ran. */
  async function largestWorkItemRead(fn: () => Promise<unknown>): Promise<number> {
    const query = pg.Client.prototype.query;
    let largest = 0;
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
      this: pg.Client,
      ...args: unknown[]
    ) {
      const first = args[0] as string | { text?: string };
      const text = typeof first === 'string' ? first : (first.text ?? '');
      const result = (query as (...a: unknown[]) => unknown).apply(this, args);
      if (
        !/^select\b[\s\S]*from "app"\."pm_work_items"/i.test(text) ||
        !(result instanceof Promise)
      ) {
        return result;
      }
      return result.then((res: pg.QueryResult) => {
        largest = Math.max(largest, res.rows.length);
        return res;
      });
    });
    try {
      await fn();
    } finally {
      spy.mockRestore();
    }
    return largest;
  }

  function move(item: PmWorkItemDto, body: Record<string, unknown>) {
    return api(pmOf(o))
      .post(items(o, `/${item.id}/move`))
      .send({ expectedVersion: item.version, ...body });
  }

  it('renumbers the column when a tie leaves no room before the card it hit, the moved card before it', async () => {
    const [a, b] = await seedColumn(o.states.backlog, [1000, 1000 + 1e-9]);
    const [mover] = await seedColumn(o.states.cancelled, [SORT_ORDER_STEP]);
    const res = await move(mover!, { stateId: o.states.backlog, sortOrder: b!.sortOrder });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // The move itself and then the renumbering: two item writes, which tells the board to reload the column.
    expect(PmWorkItemDtoSchema.parse(res.body).version).toBe(mover!.version + 2);
    const after = await column(o.states.backlog);
    expect(after.map((i) => i.id)).toEqual([a!.id, mover!.id, b!.id]);
    expect(after.map((i) => i.sortOrder)).toEqual(rebalanceSortOrders(3));
  });

  it('appends below a card at Number.MAX_SAFE_INTEGER when the drop asks for the end of the column', async () => {
    const [a, b] = await seedColumn(o.states.started, [SORT_ORDER_STEP, Number.MAX_SAFE_INTEGER]);
    const [mover] = await seedColumn(o.states.backlog, [SORT_ORDER_STEP]);
    // No order fits past the last card, so the column is renumbered with the moved card last.
    const res = await move(mover!, { stateId: o.states.started, position: 'end' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(PmWorkItemDtoSchema.parse(res.body).version).toBe(mover!.version + 2);
    const after = await column(o.states.started);
    expect(after.map((i) => i.id)).toEqual([a!.id, b!.id, mover!.id]);
    expect(after.map((i) => i.sortOrder)).toEqual(rebalanceSortOrders(3));
  });

  it('appends one step past the last card with a single write when there is room', async () => {
    const [a] = await seedColumn(o.states.started, [SORT_ORDER_STEP]);
    const [mover] = await seedColumn(o.states.backlog, [SORT_ORDER_STEP]);
    const res = await move(mover!, { stateId: o.states.started, position: 'end' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const moved = PmWorkItemDtoSchema.parse(res.body);
    expect([moved.sortOrder, moved.version]).toEqual([2 * SORT_ORDER_STEP, mover!.version + 1]);
    expect((await column(o.states.started)).map((i) => [i.id, i.version])).toEqual([
      [a!.id, a!.version],
      [mover!.id, moved.version],
    ]);
  });

  it('moves a card to the end of its own column, past a card at Number.MAX_SAFE_INTEGER', async () => {
    const [a, b] = await seedColumn(o.states.started, [1, Number.MAX_SAFE_INTEGER]);
    const res = await move(a!, { position: 'end' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await column(o.states.started)).map((i) => i.id)).toEqual([b!.id, a!.id]);
  });

  it('puts a card first when the top drop ties with a card at the smallest sort order', async () => {
    // The client halves the first order for a top drop; at Number.MIN_VALUE that is 0, so it posts the tie.
    const [a, b] = await seedColumn(o.states.started, [Number.MIN_VALUE, 1]);
    const [mover] = await seedColumn(o.states.backlog, [SORT_ORDER_STEP]);
    const res = await move(mover!, { stateId: o.states.started, sortOrder: Number.MIN_VALUE });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await column(o.states.started)).map((i) => i.id)).toEqual([mover!.id, a!.id, b!.id]);
  });

  it('answers 400 for a move with both a sort order and a position, or with neither', async () => {
    const [card] = await seedColumn(o.states.started, [SORT_ORDER_STEP]);
    for (const body of [{ sortOrder: 5, position: 'end' }, {}, { position: 'start' }]) {
      const res = await move(card!, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await column(o.states.started)).map((i) => [i.sortOrder, i.version])).toEqual([
      [card!.sortOrder, card!.version],
    ]);
  });

  it('reads only the moved card, not its whole column, when the new order ties with no other card', async () => {
    const cards = await seedColumn(
      o.states.started,
      Array.from({ length: 40 }, (_, i) => (i + 1) * SORT_ORDER_STEP),
    );
    const between = (cards[20]!.sortOrder + cards[21]!.sortOrder) / 2;
    const rows = await largestWorkItemRead(async () => {
      const res = await move(cards[0]!, { sortOrder: between });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
    expect(rows).toBeLessThanOrEqual(1);
    // Control: a tie with no room before the card it hit renumbers, so it does read the column.
    const [a, b] = await seedColumn(o.states.unstarted, [1000, 1000 + 1e-9]);
    const mover = cards[1]!;
    const tie = await largestWorkItemRead(async () => {
      const res = await move(mover, { stateId: o.states.unstarted, sortOrder: b!.sortOrder });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
    expect(tie).toBeGreaterThanOrEqual(2);
    expect((await column(o.states.unstarted)).map((i) => i.id)).toEqual([a!.id, mover.id, b!.id]);
  });

  it('reads only the moved card when it ties with a card that has room above it', async () => {
    const cards = await seedColumn(
      o.states.started,
      Array.from({ length: 40 }, (_, i) => (i + 1) * SORT_ORDER_STEP),
    );
    const rows = await largestWorkItemRead(async () => {
      const res = await move(cards[0]!, { sortOrder: cards[20]!.sortOrder });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
    expect(rows).toBeLessThanOrEqual(1);
    const after = await column(o.states.started);
    expect(after.findIndex((card) => card.id === cards[0]!.id)).toBe(
      after.findIndex((card) => card.id === cards[20]!.id) - 1,
    );
  });

  it('reads only the moved card when it goes to the end of a long column', async () => {
    const cards = await seedColumn(
      o.states.started,
      Array.from({ length: 40 }, (_, i) => (i + 1) * SORT_ORDER_STEP),
    );
    const [mover] = await seedColumn(o.states.cancelled, [SORT_ORDER_STEP]);
    const rows = await largestWorkItemRead(async () => {
      const res = await move(mover!, { stateId: o.states.started, position: 'end' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
    expect(rows).toBeLessThanOrEqual(1);
    expect((await column(o.states.started)).map((card) => card.id)).toEqual([
      ...cards.map((card) => card.id),
      mover!.id,
    ]);
  });
});

describe('(d2) Kanban move by a team member (D3)', () => {
  /** The member's own card: their `own` read grant shows them only the items assigned to them. */
  async function memberCard(name: string): Promise<{ member: Principal; item: PmWorkItemDto }> {
    const member = memberOf(k, 1);
    const item = await createItem(k, {
      name,
      stateId: k.states.unstarted,
      assigneeUserIds: [member.userId],
    });
    return { member, item };
  }

  async function position(id: string) {
    const { rows } = await ownerPool.query<{
      state_id: string;
      sort_order: number;
      version: number;
    }>('SELECT state_id, sort_order, version FROM app.pm_work_items WHERE id = $1', [id]);
    return rows[0];
  }

  it('lets a team member move their card to another state and order, audited under their id', async () => {
    const { member, item } = await memberCard('Member drag');
    const res = await api(member)
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, stateId: k.states.started, sortOrder: 42.5 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const moved = PmWorkItemDtoSchema.parse(res.body);
    expect(moved).toMatchObject({ stateId: k.states.started, sortOrder: 42.5 });
    expect(await position(item.id)).toEqual({
      state_id: k.states.started,
      sort_order: 42.5,
      version: item.version + 1,
    });

    const audit = await ownerPool.query<{ actor_kind: string; actor_id: string }>(
      `SELECT actor_kind, actor_id FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_type = 'pm_work_items' AND entity_id = $2 AND action = 'pm_work_items.update'`,
      [k.scope.tenantId, item.id],
    );
    expect(audit.rows).toEqual([{ actor_kind: 'user', actor_id: member.userId }]);
  });

  it('refuses someone off the team with 403, even with a read-every-project grant', async () => {
    const { item } = await memberCard('Not theirs');
    const finance = pmPrincipal('finance', { scope: k.scope, userId: k.outsiderUserId });
    for (const who of [outsiderOf(k), finance]) {
      const res = await api(who)
        .post(items(k, `/${item.id}/move`))
        .send({ expectedVersion: item.version, stateId: k.states.started, sortOrder: 7 });
      expect(res.status, `${who.roles.join()} ${JSON.stringify(res.body)}`).toBe(403);
    }
    expect(await position(item.id)).toEqual({
      state_id: k.states.unstarted,
      sort_order: item.sortOrder,
      version: item.version,
    });
  });

  it('answers a member of another project with 403 and another tenant with 404', async () => {
    const { item } = await memberCard('Other projects');
    const elsewhere = memberOf(a, 0);
    const otherProject = await api(elsewhere)
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, sortOrder: 7 });
    expect(otherProject.status, JSON.stringify(otherProject.body)).toBe(403);

    const foreign = await seedPmProject(appPool, db, { name: 'Foreign tenant' });
    const foreignMember = pmPrincipal('operations_officer', {
      scope: foreign.scope,
      userId: foreign.memberUserIds[0],
    });
    const otherTenant = await api(foreignMember)
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, sortOrder: 7 });
    expect(otherTenant.status, JSON.stringify(otherTenant.body)).toBe(404);
    expect((await position(item.id))?.version).toBe(item.version);
  });

  it('hides a card the member is not assigned to (404), as their board does', async () => {
    const item = await createItem(k, { name: 'Unassigned', stateId: k.states.unstarted });
    const res = await api(memberOf(k, 1))
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, sortOrder: 7 });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect((await position(item.id))?.version).toBe(item.version);
  });

  it('follows the grants, not the role: progress alone never reaches another project, read with write but no progress still moves', async () => {
    const { item } = await memberCard('Custom grants');
    const progressEverywhere = pmPrincipalWithGrants(
      [
        ['pm.work_item.read', 'all'],
        ['pm.work_item.progress', 'all'],
      ],
      { scope: k.scope, userId: k.outsiderUserId },
    );
    const refused = await api(progressEverywhere)
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, sortOrder: 7 });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);

    const writerWithoutProgress = pmPrincipalWithGrants(
      [
        ['pm.work_item.read', 'all'],
        ['pm.work_item.write', 'own'],
      ],
      { scope: k.scope, userId: k.memberUserIds[0] },
    );
    const moved = await api(writerWithoutProgress)
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, sortOrder: 7 });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await position(item.id))?.sort_order).toBe(7);
  });

  it('lets a team member whose role reads every item move any card of the project', async () => {
    // D3 lets a team member move a work item of the project; a Finance user on the team sees them all.
    const item = await createItem(k, { name: 'Seen by finance', stateId: k.states.unstarted });
    const financeOnTeam = pmPrincipal('finance', { scope: k.scope, userId: k.memberUserIds[0] });
    const res = await api(financeOnTeam)
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, stateId: k.states.started, sortOrder: 9 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('keeps every other edit with the PM: a member editing fields gets 403, a move with extra fields 400', async () => {
    const { member, item } = await memberCard('Fields stay PM-only');
    const rename = await api(member)
      .patch(items(k, `/${item.id}`))
      .send({ expectedVersion: item.version, name: 'Renamed by member' });
    expect(rename.status, JSON.stringify(rename.body)).toBe(403);
    const smuggled = await api(member)
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, sortOrder: 7, name: 'Renamed by move' });
    expect(smuggled.status, JSON.stringify(smuggled.body)).toBe(400);
    expect(await position(item.id)).toEqual({
      state_id: k.states.unstarted,
      sort_order: item.sortOrder,
      version: item.version,
    });
  });
});

describe('(d3) the move route needs work-item read (route policy on)', () => {
  let guarded: PmTestApp;

  beforeAll(async () => {
    guarded = await buildPmTestApp({
      db,
      callerState,
      imports: [PmWorkItemsModule],
      routePolicy: true,
    });
  });

  afterAll(async () => {
    await guarded?.close();
  });

  function guardedApi(who: Principal) {
    actAs(callerState, who);
    return request(guarded.baseUrl);
  }

  it('refuses the PM a move with work-item write but no work-item read (403), and moves once read is added', async () => {
    const item = await createItem(k, { name: 'Write without read', stateId: k.states.unstarted });
    const who = { scope: k.scope, userId: k.pmUserId };
    const writeOnly = pmPrincipalWithGrants([['pm.work_item.write', 'own']], who);
    const refused = await guardedApi(writeOnly)
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, sortOrder: 7 });
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    const { rows } = await ownerPool.query<{ version: number }>(
      'SELECT version FROM app.pm_work_items WHERE id = $1',
      [item.id],
    );
    expect(rows[0]?.version).toBe(item.version);

    const readAndWrite = pmPrincipalWithGrants(
      [
        ['pm.work_item.read', 'own'],
        ['pm.work_item.write', 'own'],
      ],
      who,
    );
    const moved = await guardedApi(readAndWrite)
      .post(items(k, `/${item.id}/move`))
      .send({ expectedVersion: item.version, sortOrder: 7 });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  });
});

describe('(e) filters through the list route and saved views', () => {
  let m0: string;
  let m1: string;
  let l1: string;
  let l2: string;
  /** i1..i6 by name. */
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    [m0, m1] = f.memberUserIds;
    l1 = await insertLabel(f, 'Frontend');
    l2 = await insertLabel(f, 'Backend');
    const seed: [string, Record<string, unknown>][] = [
      [
        'i1',
        {
          stateId: f.states.backlog,
          priority: 'high',
          assigneeUserIds: [m0],
          labelIds: [l1],
          targetDate: '2026-01-10',
        },
      ],
      [
        'i2',
        {
          stateId: f.states.started,
          priority: 'low',
          assigneeUserIds: [m1],
          labelIds: [l2],
          targetDate: '2026-01-20',
        },
      ],
      [
        'i3',
        {
          stateId: f.states.started,
          priority: 'high',
          assigneeUserIds: [m0, m1],
          labelIds: [l1, l2],
          targetDate: '2026-02-05',
        },
      ],
      ['i4', { stateId: f.states.completed, priority: 'medium' }],
      ['i5', { priority: 'high', assigneeUserIds: [m1], labelIds: [l1], targetDate: '2026-01-31' }],
      [
        'i6',
        {
          stateId: f.states.cancelled,
          priority: 'none',
          labelIds: [l2],
          targetDate: '2026-03-01',
        },
      ],
    ];
    for (const [name, body] of seed) {
      ids[name] = (await createItem(f, { name, ...body })).id;
    }
  });

  const pick = (...names: string[]) => names.map((n) => ids[n] as string).sort();

  it('returns exactly the matching items for each property and an AND group', async () => {
    const pm = pmOf(f);
    expect(sortedIds(await list(f, pm))).toEqual(pick('i1', 'i2', 'i3', 'i4', 'i5', 'i6'));
    expect(sortedIds(await list(f, pm, { state_group__in: 'started,completed' }))).toEqual(
      pick('i2', 'i3', 'i4'),
    );
    expect(sortedIds(await list(f, pm, { priority__exact: 'high' }))).toEqual(
      pick('i1', 'i3', 'i5'),
    );
    expect(sortedIds(await list(f, pm, { assignee_id__in: m0 }))).toEqual(pick('i1', 'i3'));
    expect(sortedIds(await list(f, pm, { label_id__in: l2 }))).toEqual(pick('i2', 'i3', 'i6'));
    expect(sortedIds(await list(f, pm, { target_date__range: '2026-01-15,2026-01-31' }))).toEqual(
      pick('i2', 'i5'),
    );
    expect(
      sortedIds(
        await list(f, pm, {
          and: [
            { priority__exact: 'high' },
            { label_id__in: l1 },
            { target_date__range: '2026-01-01,2026-01-31' },
          ],
        }),
      ),
    ).toEqual(pick('i1', 'i5'));
  });

  it('answers an invalid expression with 422 invalid_filter and an unsupported property with unsupported_filter', async () => {
    const pm = pmOf(f);
    const cases: [string, string][] = [
      ['not json', 'invalid_filter'],
      [JSON.stringify({ state_id__range: `${m0},${m1}` }), 'invalid_filter'],
      [JSON.stringify({ assignee_id__in: 'not-a-uuid' }), 'invalid_filter'],
      [JSON.stringify({ mention_id__in: m0 }), 'unsupported_filter'],
    ];
    for (const [filters, rule] of cases) {
      const res = await api(pm).get(items(f)).query({ filters });
      expect(res.status, filters).toBe(422);
      expect(ruleOf(res.body), filters).toBe(rule);
    }
  });

  it("returns a view's items, hides another user's private view (404) and refuses malformed stored filters (422)", async () => {
    const pm = pmOf(f);
    const pmo = pmPrincipal('pmo', { scope: f.scope, userId: f.outsiderUserId });
    const viewItems = (viewId: string, who: Principal) =>
      api(who).get(`/v1/pm/projects/${f.projectId}/views/${viewId}/work-items`);

    const sharedByOther = await insertView(f, {
      ownerUserId: f.outsiderUserId,
      shared: true,
      filters: { state_group: ['started'], priority: ['high'] },
    });
    const dated = await insertView(f, {
      ownerUserId: f.outsiderUserId,
      shared: true,
      filters: { assignees: [m1], target_date: ['2026-01-15', '2026-01-31'] },
    });
    const mine = await insertView(f, {
      ownerUserId: f.pmUserId,
      shared: false,
      filters: { labels: [l1] },
    });
    const othersPrivate = await insertView(f, {
      ownerUserId: f.outsiderUserId,
      shared: false,
      filters: { state: [f.states.cancelled] },
    });

    const cases: [string, string[]][] = [
      [sharedByOther, pick('i3')],
      [dated, pick('i2', 'i5')],
      [mine, pick('i1', 'i3', 'i5')],
    ];
    for (const [viewId, expected] of cases) {
      const res = await viewItems(viewId, pm);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(sortedIds(z.array(PmWorkItemDtoSchema).parse(res.body))).toEqual(expected);
    }

    expect((await viewItems(othersPrivate, pm)).status).toBe(404);
    const ownerRead = await viewItems(othersPrivate, pmo);
    expect(ownerRead.status).toBe(200);
    expect(sortedIds(z.array(PmWorkItemDtoSchema).parse(ownerRead.body))).toEqual(pick('i6'));
    // A view of another project is not found through this one.
    const elsewhere = await insertView(a, {
      ownerUserId: a.pmUserId,
      shared: true,
      filters: {},
    });
    expect((await viewItems(elsewhere, pm)).status).toBe(404);

    for (const filters of [{ state: ['not-a-uuid'] }, { target_date: ['2026-01-01'] }]) {
      const broken = await insertView(f, { ownerUserId: f.pmUserId, shared: true, filters });
      const res = await viewItems(broken, pm);
      expect(res.status, JSON.stringify(filters)).toBe(422);
      expect(ruleOf(res.body)).toBe('invalid_filter');
    }
  });

  it('answers a member of another project with 404 on the list and the view routes', async () => {
    const view = await insertView(f, { ownerUserId: f.pmUserId, shared: true, filters: {} });
    const stranger = memberOf(a, 0);
    expect((await api(stranger).get(items(f))).status).toBe(404);
    expect(
      (await api(stranger).get(`/v1/pm/projects/${f.projectId}/views/${view}/work-items`)).status,
    ).toBe(404);
  });

  it('shows a team member with an own read grant only the items assigned to them, on every read', async () => {
    // operations_officer reads work items at `own`: one assigned to them. m0 is on i1 and i3 only.
    const member = memberOf(f, 0);
    expect(sortedIds(await list(f, member))).toEqual(pick('i1', 'i3'));
    expect(sortedIds(await list(f, member, { priority__exact: 'high' }))).toEqual(pick('i1', 'i3'));

    const everything = await insertView(f, { ownerUserId: f.pmUserId, shared: true, filters: {} });
    const viewed = await api(member).get(
      `/v1/pm/projects/${f.projectId}/views/${everything}/work-items`,
    );
    expect(viewed.status, JSON.stringify(viewed.body)).toBe(200);
    expect(sortedIds(z.array(PmWorkItemDtoSchema).parse(viewed.body))).toEqual(pick('i1', 'i3'));

    const own = await api(member).get(items(f, `/${ids.i1}`));
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(PmWorkItemDtoSchema.parse(own.body).id).toBe(ids.i1);
    expect((await api(member).get(items(f, `/${ids.i1}/comments`))).status).toBe(200);

    expect((await api(member).get(items(f, `/${ids.i2}`))).status).toBe(404);
    expect((await api(member).get(items(f, `/${ids.i2}/comments`))).status).toBe(404);

    // THE PM sees every item even with the same `own` grant, assigned to none of them.
    const pmWithOwnGrant = pmPrincipal('operations_officer', {
      scope: f.scope,
      userId: f.pmUserId,
    });
    expect(sortedIds(await list(f, pmWithOwnGrant))).toEqual(
      pick('i1', 'i2', 'i3', 'i4', 'i5', 'i6'),
    );
  });
});

describe('(f) progress, relations and comments', () => {
  const commentCount = (workItemId: string) =>
    count(
      a.scope,
      sql`SELECT count(*)::int AS n FROM app.pm_work_item_comments WHERE work_item_id = ${workItemId}::uuid`,
    );

  it('lets an assignee change the state and comment, and answers a non-assignee member 404', async () => {
    const assignee = memberOf(a, 0);
    const other = memberOf(a, 1);
    const item = await createItem(a, { name: 'Build header', assigneeUserIds: [assignee.userId] });

    const started = await api(assignee)
      .post(items(a, `/${item.id}/progress`))
      .send({
        expectedVersion: item.version,
        stateId: a.states.started,
        comment: 'Started <b>work</b> & tests',
      });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const afterStart = PmWorkItemDtoSchema.parse(started.body);
    expect(afterStart.stateId).toBe(a.states.started);
    expect(afterStart.version).toBe(item.version + 1);
    expect(afterStart.completedAt).toBeNull();

    const stored = await inTx(a.scope, (tx) =>
      tx.execute<{ comment_html: string; comment_stripped: string; author_user_id: string }>(
        sql`SELECT comment_html, comment_stripped, author_user_id FROM app.pm_work_item_comments
            WHERE work_item_id = ${item.id}::uuid`,
      ),
    );
    // The progress comment is plain text, so it is stored escaped, never as markup.
    expect(stored.rows).toEqual([
      {
        comment_html: 'Started &lt;b&gt;work&lt;/b&gt; &amp; tests',
        comment_stripped: 'Started <b>work</b> & tests',
        author_user_id: assignee.userId,
      },
    ]);

    const completed = await api(assignee)
      .post(items(a, `/${item.id}/progress`))
      .send({ expectedVersion: afterStart.version, stateId: a.states.completed });
    expect(completed.status, JSON.stringify(completed.body)).toBe(200);
    const afterDone = PmWorkItemDtoSchema.parse(completed.body);
    expect(afterDone.completedAt).not.toBeNull();

    const refused = await api(other)
      .post(items(a, `/${item.id}/progress`))
      .send({ expectedVersion: afterDone.version, stateId: a.states.started, comment: 'Mine now' });
    // An `own` reader sees only the items assigned to them, so another's item, its thread and every write to either
    // answer not found, as the reads do.
    expect(refused.status).toBe(404);
    expect((await api(other).get(items(a, `/${item.id}/comments`))).status).toBe(404);
    expect(
      (
        await api(other)
          .post(items(a, `/${item.id}/comments`))
          .send({ commentHtml: '<p>Hi</p>' })
      ).status,
    ).toBe(404);
    expect(await commentCount(item.id)).toBe(1);
    const unchanged = (await list(a, pmOf(a))).find((i) => i.id === item.id);
    expect(unchanged?.stateId).toBe(a.states.completed);
    expect(unchanged?.version).toBe(afterDone.version);

    const stale = await api(assignee)
      .post(items(a, `/${item.id}/progress`))
      .send({ expectedVersion: item.version, comment: 'Late note' });
    expect(stale.status).toBe(409);
    expect(await commentCount(item.id)).toBe(1);
  });

  it('refuses a self relation (422), keeps one relation per ordered pair, and deletes by pair and type', async () => {
    const pm = pmOf(a);
    const one = await createItem(a, { name: 'One' });
    const two = await createItem(a, { name: 'Two' });
    const foreignItem = await createItem(f, { name: 'Elsewhere' });
    const relations = (suffix = '') => items(a, `/${one.id}/relations${suffix}`);
    const pairCount = () =>
      count(
        a.scope,
        sql`SELECT count(*)::int AS n FROM app.pm_work_item_relations WHERE work_item_id = ${one.id}::uuid`,
      );

    const self = await api(pm)
      .post(relations())
      .send({ relatedWorkItemId: one.id, relationType: 'relates_to' });
    expect(self.status).toBe(422);
    expect(ruleOf(self.body)).toBe('relation_self');

    const foreign = await api(pm)
      .post(relations())
      .send({ relatedWorkItemId: foreignItem.id, relationType: 'relates_to' });
    expect(foreign.status).toBe(422);
    expect(ruleOf(foreign.body)).toBe('related_not_in_project');

    const first = await api(pm)
      .post(relations())
      .send({ relatedWorkItemId: two.id, relationType: 'blocked_by' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const created = RelationSchema.parse(first.body);
    expect(created).toMatchObject({
      workItemId: one.id,
      relatedWorkItemId: two.id,
      relationType: 'blocked_by',
      createdBy: pm.userId,
    });

    const again = await api(pm)
      .post(relations())
      .send({ relatedWorkItemId: two.id, relationType: 'blocked_by' });
    expect(RelationSchema.parse(again.body).id).toBe(created.id);
    const retyped = await api(pm)
      .post(relations())
      .send({ relatedWorkItemId: two.id, relationType: 'relates_to' });
    expect(retyped.status).toBe(200);
    expect(RelationSchema.parse(retyped.body)).toMatchObject({
      id: created.id,
      relationType: 'relates_to',
    });
    expect(await pairCount()).toBe(1);

    // The reverse direction is a pair of its own.
    const reverse = await api(pm)
      .post(items(a, `/${two.id}/relations`))
      .send({ relatedWorkItemId: one.id, relationType: 'relates_to' });
    expect(reverse.status).toBe(200);
    expect(RelationSchema.parse(reverse.body).id).not.toBe(created.id);

    expect(
      (
        await api(memberOf(a, 0))
          .post(relations())
          .send({ relatedWorkItemId: two.id, relationType: 'duplicate' })
      ).status,
    ).toBe(403);

    const wrongType = await api(pm)
      .delete(relations())
      .send({ relatedWorkItemId: two.id, relationType: 'blocked_by' });
    expect(wrongType.status).toBe(404);
    const removed = await api(pm)
      .delete(relations())
      .send({ relatedWorkItemId: two.id, relationType: 'relates_to' });
    expect(removed.status).toBe(204);
    expect(await pairCount()).toBe(0);
    const twice = await api(pm)
      .delete(relations())
      .send({ relatedWorkItemId: two.id, relationType: 'relates_to' });
    expect(twice.status).toBe(404);
  });

  it("lists, posts and soft-deletes one's own comments, and refuses deleting someone else's", async () => {
    const pm = pmOf(a);
    const assignee = memberOf(a, 0);
    const item = await createItem(a, { name: 'Footer', assigneeUserIds: [assignee.userId] });
    const comments = (suffix = '') => items(a, `/${item.id}/comments${suffix}`);

    const byAssignee = await api(assignee)
      .post(comments())
      .send({ commentHtml: '<p>Fixed the <em>footer</em></p>' });
    expect(byAssignee.status, JSON.stringify(byAssignee.body)).toBe(201);
    const assigneeComment = CommentSchema.parse(byAssignee.body);
    expect(assigneeComment).toMatchObject({
      workItemId: item.id,
      authorUserId: assignee.userId,
      commentHtml: '<p>Fixed the <em>footer</em></p>',
    });
    const byPm = await api(pm).post(comments()).send({ commentHtml: '<p>Thanks</p>' });
    expect(byPm.status).toBe(201);
    const pmComment = CommentSchema.parse(byPm.body);

    const stripped = await inTx(a.scope, (tx) =>
      tx.execute<{ comment_stripped: string }>(
        sql`SELECT comment_stripped FROM app.pm_work_item_comments WHERE id = ${assigneeComment.id}::uuid`,
      ),
    );
    expect(stripped.rows[0]?.comment_stripped).toBe('Fixed the footer');

    const listed = await api(assignee).get(comments());
    expect(listed.status).toBe(200);
    expect(
      z
        .array(CommentSchema)
        .parse(listed.body)
        .map((c) => c.id),
    ).toEqual([assigneeComment.id, pmComment.id]);

    // Not even the PM deletes another person's comment.
    expect((await api(pm).delete(comments(`/${assigneeComment.id}`))).status).toBe(403);
    expect((await api(assignee).delete(comments(`/${pmComment.id}`))).status).toBe(403);

    expect((await api(assignee).delete(comments(`/${assigneeComment.id}`))).status).toBe(204);
    const afterDelete = await api(pm).get(comments());
    expect(
      z
        .array(CommentSchema)
        .parse(afterDelete.body)
        .map((c) => c.id),
    ).toEqual([pmComment.id]);
    // Soft: the row stays with deleted_at set.
    const row = await inTx(a.scope, (tx) =>
      tx.execute<{ deleted: boolean }>(
        sql`SELECT deleted_at IS NOT NULL AS deleted FROM app.pm_work_item_comments
            WHERE id = ${assigneeComment.id}::uuid`,
      ),
    );
    expect(row.rows).toEqual([{ deleted: true }]);
    expect((await api(assignee).delete(comments(`/${assigneeComment.id}`))).status).toBe(404);
  });

  it('refuses an author who has been taken off the item from deleting their own comment (404: the item is hidden now)', async () => {
    const pm = pmOf(a);
    const author = memberOf(a, 0);
    const item = await createItem(a, { name: 'Search page', assigneeUserIds: [author.userId] });
    const posted = await api(author)
      .post(items(a, `/${item.id}/comments`))
      .send({ commentHtml: '<p>Index built</p>' });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const comment = CommentSchema.parse(posted.body);

    const reassigned = await api(pm)
      .post(items(a, `/${item.id}/assign`))
      .send({ expectedVersion: item.version, assigneeUserIds: [a.memberUserIds[1]] });
    expect(reassigned.status, JSON.stringify(reassigned.body)).toBe(200);

    const refused = await api(author).delete(items(a, `/${item.id}/comments/${comment.id}`));
    // The author reads at `own`, so once unassigned the item is not theirs to see, and the delete is 404 like a read.
    expect(refused.status, JSON.stringify(refused.body)).toBe(404);
    const row = await inTx(a.scope, (tx) =>
      tx.execute<{ deleted: boolean }>(
        sql`SELECT deleted_at IS NOT NULL AS deleted FROM app.pm_work_item_comments
            WHERE id = ${comment.id}::uuid`,
      ),
    );
    expect(row.rows).toEqual([{ deleted: false }]);
  });
});

describe('(g) work item document and relation reads', () => {
  it('lists the item’s live documents with ordered versions and hides removed or foreign ones', async () => {
    const pm = pmOf(a);
    const item = await createItem(a, { name: 'Documented item' });
    const other = await createItem(a, { name: 'Other documented item' });
    const clean = await seedPmDocument(
      db,
      a.scope,
      { ownerType: PM_WORK_ITEM_OWNER_TYPE, ownerId: item.id },
      'clean',
    );
    const newest = await addPmDocumentVersion(db, a.scope, clean.documentId, 'quarantined');
    const removed = await seedPmDocument(
      db,
      a.scope,
      { ownerType: PM_WORK_ITEM_OWNER_TYPE, ownerId: item.id },
      'clean',
    );
    await removePmDocument(db, a.scope, removed.documentId);
    const otherItem = await seedPmDocument(
      db,
      a.scope,
      { ownerType: PM_WORK_ITEM_OWNER_TYPE, ownerId: other.id },
      'clean',
    );
    const projectFile = await seedPmDocument(
      db,
      a.scope,
      { ownerType: PROJECT_SHARED_DOCUMENT_OWNER_TYPE, ownerId: a.projectId },
      'clean',
    );

    const res = await api(pm).get(items(a, `/${item.id}/documents`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const docs = z.array(WorkItemDocumentSchema).parse(res.body);
    expect(docs.map((d) => d.id)).toEqual([clean.documentId]);
    expect(docs[0]).toMatchObject({
      id: clean.documentId,
      ownerType: PM_WORK_ITEM_OWNER_TYPE,
      ownerId: item.id,
      currentVersionId: clean.versionId,
    });
    expect(docs[0]!.versions.map((v) => [v.id, v.version, v.status])).toEqual([
      [clean.versionId, 1, 'clean'],
      [newest, 2, 'quarantined'],
    ]);
    expect([otherItem.documentId, removed.documentId, projectFile.documentId]).not.toContain(
      docs[0]!.id,
    );
    expect((await api(pm).get(items(a, `/${item.id}/documents`))).status).toBe(200);
  });

  it('lists the item’s relations oldest first and leaves reverse pairs out', async () => {
    const pm = pmOf(a);
    const item = await createItem(a, { name: 'Related item' });
    const second = await createItem(a, { name: 'Second related item' });
    const third = await createItem(a, { name: 'Third related item' });
    const first = await api(pm)
      .post(items(a, `/${item.id}/relations`))
      .send({ relatedWorkItemId: second.id, relationType: 'blocked_by' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const secondRelation = await api(pm)
      .post(items(a, `/${item.id}/relations`))
      .send({ relatedWorkItemId: third.id, relationType: 'relates_to' });
    expect(secondRelation.status).toBe(200);
    const reverse = await api(pm)
      .post(items(a, `/${second.id}/relations`))
      .send({ relatedWorkItemId: item.id, relationType: 'relates_to' });
    expect(reverse.status).toBe(200);

    const res = await api(pm).get(items(a, `/${item.id}/relations`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const relations = z.array(RelationSchema).parse(res.body);
    expect(relations.map((r) => r.relatedWorkItemId)).toEqual([second.id, third.id]);
    expect(relations.map((r) => r.relationType)).toEqual(['blocked_by', 'relates_to']);
    expect(relations.map((r) => r.id)).not.toContain(RelationSchema.parse(reverse.body).id);

    const removed = await api(pm)
      .delete(items(a, `/${item.id}/relations`))
      .send({ relatedWorkItemId: second.id, relationType: 'blocked_by' });
    expect(removed.status).toBe(204);
    const after = await api(pm).get(items(a, `/${item.id}/relations`));
    expect(
      z
        .array(RelationSchema)
        .parse(after.body)
        .map((r) => r.relatedWorkItemId),
    ).toEqual([third.id]);
  });

  it('refuses document and relation reads off the team, off an unassigned item, another project and tenant', async () => {
    const pm = pmOf(a);
    const member = memberOf(a, 0);
    const item = await createItem(a, {
      name: 'Assigned item',
      assigneeUserIds: [member.userId],
    });
    const hidden = await createItem(a, { name: 'Unassigned item' });

    expect((await api(member).get(items(a, `/${item.id}/documents`))).status).toBe(200);
    expect((await api(member).get(items(a, `/${item.id}/relations`))).status).toBe(200);
    expect((await api(member).get(items(a, `/${hidden.id}/documents`))).status).toBe(404);
    expect((await api(member).get(items(a, `/${hidden.id}/relations`))).status).toBe(404);

    for (const who of [outsiderOf(a), memberOf(f, 0)]) {
      expect((await api(who).get(items(a, `/${item.id}/documents`))).status).toBe(404);
      expect((await api(who).get(items(a, `/${item.id}/relations`))).status).toBe(404);
    }

    const foreign = await seedPmProject(appPool, db, { name: 'Read foreign tenant' });
    const foreignPm = pmOf(foreign);
    expect((await api(foreignPm).get(items(a, `/${item.id}/documents`))).status).toBe(404);
    expect((await api(foreignPm).get(items(a, `/${item.id}/relations`))).status).toBe(404);
    expect((await api(pm).get(items(a, `/${item.id}/documents`))).status).toBe(200);
  });
});
