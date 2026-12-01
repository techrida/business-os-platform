// Integration tests for the staff side of the project's customer thread (P5-U4 stream D), against a real Postgres
// (createTestDatabase: real migrations, the real bos_app role), over HTTP through the production setup (configureApp,
// ErrorBodyFilter). Pins: reach (404 on the list, 403 on a write), the body bounds, the soft delete of one's own
// comment and the refusal of anyone else's, and the closed thread of a completed project. Faked: the request caller (PmCaller); @Can is asserted as metadata.
// Run: pnpm --filter @bos/api exec vitest run src/modules/pm/milestones/portal-comments/pm-portal-comments.integration.test.ts
import 'reflect-metadata';

import type { Permission } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Reflector } from '@nestjs/core';
import { type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../../../../platform/authz/decorators';
import type { Db } from '../../../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../../../platform/db/tx';
import { PM_RULE_DETAIL } from '../../pm-errors';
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
} from '../../testing/pm.fixture';
import { PmPortalCommentsController } from './pm-portal-comments.controller';
import { type PmPortalCommentDto, PmPortalCommentsService } from './pm-portal-comments.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let a: PmSeededProject;
let b: PmSeededProject;
let state: PmCallerState;
let t: PmTestApp;

function exec(scope: TxScope, query: SQL) {
  return withTx(db, scope, systemActor('pm-portal-comments-test'), (tx) => tx.execute(query));
}

/** operations_officer: `project.read` at `own`, so reach comes from the team row alone. */
const member = (index: 0 | 1) =>
  pmPrincipal('operations_officer', { scope: a.scope, userId: a.memberUserIds[index] });
const url = (projectId = a.projectId) => `/v1/pm/projects/${projectId}/portal-comments`;

function post(body: unknown) {
  return request(t.baseUrl).post(url()).send({ body });
}

async function list(): Promise<PmPortalCommentDto[]> {
  const res = await request(t.baseUrl).get(url());
  expect(res.status, res.text).toBe(200);
  return (res.body as { items: PmPortalCommentDto[] }).items;
}

async function deletedAt(id: string): Promise<Date | null> {
  const { rows } = await exec(
    a.scope,
    sql`SELECT deleted_at FROM app.project_portal_comments WHERE id = ${id}::uuid`,
  );
  return (rows[0] as { deleted_at: Date | null }).deleted_at;
}

function expectRule(res: request.Response, status: number, rule: string): void {
  expect(res.status, res.text).toBe(status);
  expect(
    (res.body as { error: { details?: Record<string, unknown> } }).error.details,
  ).toMatchObject({ [PM_RULE_DETAIL]: rule });
}

/** Completed takes an approved budget and a closed checklist (projects_guard); a test only needs the status. */
async function markCompleted(projectId: string): Promise<void> {
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  const client = await admin.connect();
  try {
    await client.query("SET session_replication_role = 'replica'");
    await client.query(
      `UPDATE app.projects SET status = 'completed', completed_at = now(), baseline_budget_approved_at = now()
       WHERE id = $1`,
      [projectId],
    );
  } finally {
    client.release();
    await admin.end();
  }
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  db = drizzle({ client: appPool });
  a = await seedPmProject(appPool, db);
  b = await seedPmProject(appPool, db, { scope: a.scope, name: 'Office move' });
  state = pmCallerState(member(0));
  t = await buildPmTestApp({
    db,
    callerState: state,
    controllers: [PmPortalCommentsController],
    providers: [PmPortalCommentsService],
  });
});

afterAll(async () => {
  await t?.close();
  await appPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  actAs(state, member(0));
});

describe('route permissions', () => {
  it('every route needs project.read', () => {
    const reflector = new Reflector();
    const proto = PmPortalCommentsController.prototype;
    for (const handler of ['list', 'create', 'remove'] as const) {
      expect(reflector.get<Permission>(CAN_KEY, proto[handler]), handler).toBe('project.read');
    }
  });
});

describe('portal comments', () => {
  it('answers a caller who cannot reach the project 404 on the list and 403 on a comment', async () => {
    actAs(state, pmPrincipal('operations_officer', { scope: a.scope, userId: b.pmUserId }));
    expect((await request(t.baseUrl).get(url())).status).toBe(404);
    expect((await post('Hello')).status).toBe(403);

    actAs(
      state,
      pmPrincipalWithGrants([['project.read', 'own']], {
        scope: a.scope,
        userId: a.outsiderUserId,
      }),
    );
    expect((await request(t.baseUrl).get(url())).status).toBe(404);
  });

  it('takes a trimmed body of 1 to 10,000 characters as a staff comment, and refuses others with 400', async () => {
    for (const body of ['', '   ', 'x'.repeat(10_001)]) {
      const res = await post(body);
      expect(res.status, `${body.length} chars: ${res.text}`).toBe(400);
    }
    expect((await request(t.baseUrl).post(url()).send({})).status).toBe(400);

    const longest = await post('y'.repeat(10_000));
    expect(longest.status, longest.text).toBe(201);
    const res = await post('  The staging link is ready.  ');
    expect(res.status, res.text).toBe(201);
    expect(res.body).toMatchObject({
      projectId: a.projectId,
      authorUserId: a.memberUserIds[0],
      authorKind: 'staff',
      body: 'The staging link is ready.',
    });
  });

  it("soft-deletes the caller's own comment, refuses anyone else's with 403, and keeps the row", async () => {
    const mine = (await post('Mine')).body as PmPortalCommentDto;
    const theirs = await (async () => {
      actAs(state, member(1));
      const res = await post('Theirs');
      actAs(state, member(0));
      return res.body as PmPortalCommentDto;
    })();
    // A customer comment by a user of the tenant: staff never delete one.
    const { rows } = await exec(
      a.scope,
      sql`INSERT INTO app.project_portal_comments
            (tenant_id, organization_id, project_id, author_user_id, author_kind, body)
          VALUES (${a.scope.tenantId}::uuid, ${a.scope.organizationId}::uuid, ${a.projectId}::uuid,
            ${a.outsiderUserId}::uuid, 'customer', 'When is the demo?') RETURNING id`,
    );
    const customerCommentId = (rows[0] as { id: string }).id;

    const before = (await list()).map((c) => c.id);
    expect(before).toEqual(expect.arrayContaining([mine.id, theirs.id, customerCommentId]));

    for (const id of [theirs.id, customerCommentId]) {
      const refused = await request(t.baseUrl).delete(`${url()}/${id}`);
      expect(refused.status, refused.text).toBe(403);
      expect(await deletedAt(id)).toBeNull();
    }

    const deleted = await request(t.baseUrl).delete(`${url()}/${mine.id}`);
    expect(deleted.status, deleted.text).toBe(204);
    expect(await deletedAt(mine.id)).not.toBeNull();
    expect((await list()).map((c) => c.id)).not.toContain(mine.id);
    expect((await request(t.baseUrl).delete(`${url()}/${mine.id}`)).status).toBe(404);
  });

  // 0224's projects_status_check has no 'cancelled' yet (P5-U3 widens it), so completed stands for both closed
  // statuses here; assertProjectEditable refuses each of PM_READ_ONLY_PROJECT_STATUSES alike.
  it('refuses a new comment and a delete on a completed project with 422 project_read_only, keeping the row', async () => {
    const done = await seedPmProject(appPool, db, { scope: a.scope, name: 'Finished job' });
    actAs(
      state,
      pmPrincipal('operations_officer', { scope: a.scope, userId: done.memberUserIds[0] }),
    );
    const posted = await request(t.baseUrl)
      .post(url(done.projectId))
      .send({ body: 'Before close' });
    expect(posted.status, posted.text).toBe(201);
    const id = (posted.body as PmPortalCommentDto).id;

    await markCompleted(done.projectId);
    expectRule(
      await request(t.baseUrl).post(url(done.projectId)).send({ body: 'After close' }),
      422,
      'project_read_only',
    );
    expectRule(
      await request(t.baseUrl).delete(`${url(done.projectId)}/${id}`),
      422,
      'project_read_only',
    );
    expect(await deletedAt(id)).toBeNull();
    const thread = await request(t.baseUrl).get(url(done.projectId));
    expect(thread.status, thread.text).toBe(200);
    expect((thread.body as { items: PmPortalCommentDto[] }).items.map((c) => c.id)).toEqual([id]);
  });
});
