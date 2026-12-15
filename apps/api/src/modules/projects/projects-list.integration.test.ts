import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import {
  ListProjectsQuerySchema,
  ProjectDtoSchema,
  ProjectListResponseSchema,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg, { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import { ProjectsLifecycleService } from './projects-lifecycle.service';
import { ProjectsController } from './projects.controller';
import { createProjectsFixture, type ProjectsFixture } from './test/projects.fixture';

let app: INestApplication;
let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let f: ProjectsFixture;
let draftId: string;
let plannedId: string;
let otherPmId: string;
let customer: string;
let otherOrgId: string;
let otherTenantId: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  const connections = { ownerPool, db: drizzle({ client: appPool }) };
  f = await createProjectsFixture(connections);
  f.as('pmo');
  customer = await f.seedCustomer();
  const draft = await f.lifecycle.createManual(
    {
      name: 'North rooftop installation',
      type: 'software',
      customerPartyId: customer,
      projectManagerUserId: f.users.pm,
      reason: 'Paper agreement',
    },
    randomUUID(),
  );
  draftId = draft.id;
  plannedId = (await f.seedProject('planned', { customerPartyId: customer })).projectId;
  otherPmId = (await f.seedProject('draft', { pm: 'otherPm' })).projectId;

  const organizationId = randomUUID();
  await withTx(drizzle({ client: ownerPool }), f.scope, systemActor('list-fixture'), (tx) =>
    tx.execute(sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
      VALUES (${organizationId}, ${f.scope.tenantId}, ${organizationId}, 'Other entity', 'OTHER', 'Other entity', false)`),
  );
  const other = await createProjectsFixture(connections, {
    tenantId: f.scope.tenantId,
    organizationId,
    idpOrgId: f.idpOrgId,
  });
  otherOrgId = (await other.seedProject('draft')).projectId;
  const tenant = await createProjectsFixture(connections);
  otherTenantId = (await tenant.seedProject('draft')).projectId;
  await f.systemTx((tx) =>
    tx.execute(sql`INSERT INTO app.project_team_members
      (tenant_id, organization_id, project_id, user_id, project_role)
      VALUES (${f.scope.tenantId}, ${f.scope.organizationId}, ${draftId}, ${f.users.sales}, 'Engineer')`),
  );
  const module = await Test.createTestingModule({
    controllers: [ProjectsController],
    providers: [{ provide: ProjectsLifecycleService, useValue: f.lifecycle }],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

const query = (raw: Record<string, unknown> = {}) => ListProjectsQuerySchema.parse(raw);
const ids = (items: { id: string }[]) => items.map((item) => item.id);

async function readsOf(table: string, fn: () => Promise<unknown>): Promise<number> {
  const query = pg.Client.prototype.query;
  let reads = 0;
  const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
    this: pg.Client,
    ...args: unknown[]
  ) {
    const first = args[0] as string | { text?: string };
    const text = typeof first === 'string' ? first : (first.text ?? '');
    const result = (query as (...a: unknown[]) => unknown).apply(this, args);
    if (
      !new RegExp(`^select\\b[\\s\\S]*from "app"\\."${table}"`, 'i').test(text) ||
      !(result instanceof Promise)
    ) {
      return result;
    }
    return result.then((res: pg.QueryResult) => {
      reads++;
      return res;
    });
  });
  try {
    await fn();
  } finally {
    spy.mockRestore();
  }
  return reads;
}

describe('GET projects service list', () => {
  it('counts and pages only projects of the acting entity; each DTO is the same as detail', async () => {
    f.as('pmo');
    const all = await f.lifecycle.list(query());
    expect(all.total).toBe(3);
    expect(ids(all.items)).toEqual(expect.arrayContaining([draftId, plannedId, otherPmId]));
    expect(ids(all.items)).not.toContain(otherOrgId);
    expect(ids(all.items)).not.toContain(otherTenantId);
    expect(ProjectListResponseSchema.parse(all.items)).toEqual(all.items);
    for (const item of all.items) expect(item).toEqual(await f.lifecycle.get(item.id));
    // `updatedAt` in the DTO is cut to milliseconds; the database orders by microseconds.
    const expectedOrder = await ownerPool.query<{ id: string }>(
      'SELECT id FROM app.projects WHERE id = ANY($1::uuid[]) ORDER BY updated_at DESC, id DESC',
      [ids(all.items)],
    );
    expect(ids(all.items)).toEqual(expectedOrder.rows.map((row) => row.id));
    expect(await f.lifecycle.list(query({ limit: '1', offset: '1' }))).toEqual({
      total: 3,
      items: [all.items[1]],
    });
  });

  it('reads teams and closure rows once per page and returns the same DTOs as detail', async () => {
    f.as('pmo');
    expect(await readsOf('project_team_members', () => f.lifecycle.list(query()))).toBe(1);
    expect(await readsOf('project_closure_checklists', () => f.lifecycle.list(query()))).toBe(1);
    const listed = await f.lifecycle.list(query());
    for (const item of listed.items) expect(item).toEqual(await f.lifecycle.get(item.id));
  });

  it('combines repeated or comma-separated status, manager and customer filters before counting', async () => {
    f.as('pmo');
    const all = await f.lifecycle.list(
      query({
        status: ['draft,planned', 'active'],
        projectManagerUserId: f.users.pm,
        customerPartyId: customer,
      }),
    );
    expect(all.total).toBe(2);
    expect(ids(all.items)).toEqual(expect.arrayContaining([draftId, plannedId]));
    expect(ids((await f.lifecycle.list(query({ status: 'planned' }))).items)).toEqual([plannedId]);
    expect(
      ids((await f.lifecycle.list(query({ projectManagerUserId: f.users.otherPm }))).items),
    ).toEqual([otherPmId]);
  });

  it('searches the code and name by case-insensitive literal substring', async () => {
    f.as('pmo');
    const draft = await f.lifecycle.get(draftId);
    expect(ids((await f.lifecycle.list(query({ q: 'ROOFTOP' }))).items)).toEqual([draftId]);
    expect(ids((await f.lifecycle.list(query({ q: draft.code.toLowerCase() }))).items)).toEqual([
      draftId,
    ]);
    expect(await f.lifecycle.list(query({ q: 'not a match' }))).toEqual({ items: [], total: 0 });
  });

  it('applies the same own-project reach as detail and denies a missing grant', async () => {
    f.asUser(f.users.pm, 'sales');
    const own = await f.lifecycle.list(query());
    expect(own.total).toBe(2);
    expect(ids(own.items)).toEqual(expect.arrayContaining([draftId, plannedId]));
    expect(await f.lifecycle.list(query({ projectManagerUserId: f.users.otherPm }))).toEqual({
      total: 0,
      items: [],
    });
    await expect(f.lifecycle.get(otherPmId)).rejects.toMatchObject({ status: 404 });
    f.asUser(f.users.pm, 'customer_user');
    await expect(f.lifecycle.list(query())).rejects.toMatchObject({ status: 403 });
  });
});

describe('GET /v1/projects team read reach', () => {
  it.each(['own', 'department'] as const)('lists the team project at %s scope', async (scope) => {
    f.as('sales');
    const current = f.caller.current.bind(f.caller);
    const spy = vi.spyOn(f.caller, 'current').mockImplementation(() => {
      const c = current();
      const grants = new Map(c.principal.grants);
      grants.set('project.read', scope);
      return { ...c, principal: { ...c.principal, grants } };
    });
    try {
      const response = await request(app.getHttpServer() as Server)
        .get('/v1/projects')
        .expect(200);
      expect(response.headers['x-total-count']).toBe('1');
      expect(ids(ProjectListResponseSchema.parse(response.body))).toEqual([draftId]);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['own', 'department'] as const)('opens the team project at %s scope', async (scope) => {
    f.as('sales');
    const current = f.caller.current.bind(f.caller);
    const spy = vi.spyOn(f.caller, 'current').mockImplementation(() => {
      const c = current();
      const grants = new Map(c.principal.grants);
      grants.set('project.read', scope);
      return { ...c, principal: { ...c.principal, grants } };
    });
    try {
      const response = await request(app.getHttpServer() as Server)
        .get(`/v1/projects/${draftId}`)
        .expect(200);
      expect(ProjectDtoSchema.parse(response.body).id).toBe(draftId);
      await request(app.getHttpServer() as Server)
        .get(`/v1/projects/${otherPmId}`)
        .expect(404);
      await request(app.getHttpServer() as Server)
        .get(`/v1/projects/${otherOrgId}`)
        .expect(404);
      await request(app.getHttpServer() as Server)
        .get(`/v1/projects/${otherTenantId}`)
        .expect(404);
    } finally {
      spy.mockRestore();
    }
  });

  it('still lists and opens projects for their manager at own scope', async () => {
    f.asUser(f.users.pm, 'sales');
    const response = await request(app.getHttpServer() as Server)
      .get('/v1/projects')
      .expect(200);
    expect(ids(ProjectListResponseSchema.parse(response.body))).toEqual(
      expect.arrayContaining([draftId, plannedId]),
    );
    expect(response.headers['x-total-count']).toBe('2');
    await request(app.getHttpServer() as Server)
      .get(`/v1/projects/${draftId}`)
      .expect(200);
    await request(app.getHttpServer() as Server)
      .get(`/v1/projects/${otherPmId}`)
      .expect(404);
  });
});
