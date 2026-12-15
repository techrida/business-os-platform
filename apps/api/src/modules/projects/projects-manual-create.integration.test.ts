// ProjectsLifecycleService.createManual against a migrated database (P5-U3 DESIGN P1, D-P5-01): the real lifecycle
// service, AuditService, NumberingService and the 0224/0226 project triggers. Faked: the request context (caller) and
// notify. Setup: test/projects.fixture.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_PM_STATES,
  ProjectDtoSchema,
  CreateManualProjectBodySchema,
  ListProjectsQuerySchema,
  type CreateManualProjectBody,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SearchService } from '../search/search.service';
import { PROJECT_SEARCH } from './project.search-provider';
import { summaries } from '../portal-projects/portal-projects.customer';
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
  f.as('pmo');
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

/** A manual-create body with a name unique to the test, so the projects it made can be counted by name. */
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
  return Number(rows[0]?.n ?? 0);
}

async function auditOf(projectId: string): Promise<{ action: string; meta: unknown }[]> {
  const { rows } = await ownerPool.query<{ action: string; meta: unknown }>(
    'SELECT action, meta FROM audit.audit_events WHERE entity_id = $1 ORDER BY occurred_at, id',
    [projectId],
  );
  return rows;
}

describe('P1 createManual', () => {
  it('stores the business category of a project made by hand', async () => {
    f.as('pmo');
    const customerPartyId = await f.seedCustomer();
    const categorized = ProjectDtoSchema.parse(
      await f.lifecycle.createManual(
        bodyFor(customerPartyId, { businessCategory: 'consulting' }),
        randomUUID(),
      ),
    );
    expect(categorized.businessCategory).toBe('consulting');
    expect((await f.readProject(categorized.id)).businessCategory).toBe('consulting');

    const uncategorized = ProjectDtoSchema.parse(
      await f.lifecycle.createManual(bodyFor(customerPartyId), randomUUID()),
    );
    expect(uncategorized.businessCategory).toBeNull();
    expect((await f.readProject(uncategorized.id)).businessCategory).toBeNull();
  });

  it('PMO makes a draft manual project on a confirmed order of the same customer, audited', async () => {
    const order = await f.seedConfirmedSalesOrder();
    const body = bodyFor(order.customerPartyId, { salesOrderId: order.salesOrderId });
    const dto = ProjectDtoSchema.parse(await f.lifecycle.createManual(body, randomUUID()));
    expect({
      status: dto.status,
      origin: dto.origin,
      customerPartyId: dto.customerPartyId,
      salesOrderId: dto.salesOrderId,
      quotationId: dto.quotationId,
      handoverId: dto.handoverId,
      projectManagerUserId: dto.projectManagerUserId,
    }).toEqual({
      status: 'draft',
      origin: 'manual',
      customerPartyId: order.customerPartyId,
      salesOrderId: order.salesOrderId,
      quotationId: order.quotationId,
      handoverId: null,
      projectManagerUserId: f.users.pm,
    });
    expect(dto.team.map((m) => m.userId)).toEqual([f.users.pm]);
    expect(dto.closure).toHaveLength(5);
    const states = await ownerPool.query(
      'SELECT name, "group", color, is_default FROM app.pm_states WHERE project_id = $1 ORDER BY sequence',
      [dto.id],
    );
    expect(states.rows).toEqual(
      DEFAULT_PM_STATES.map((state, index) => ({
        ...state,
        is_default: index === 0,
      })),
    );
    expect((await f.readProject(dto.id)).manualReason).toBe(body.reason);
    const created = (await auditOf(dto.id)).find((a) => a.action === 'project.created');
    expect(created?.meta).toEqual({ reason: body.reason, source: 'manual' });
  });

  it('creates an internal project with a description and audit reason, readable by the creator', async () => {
    const body = CreateManualProjectBodySchema.parse({
      name: 'Internal operations',
      type: 'service',
      projectManagerUserId: f.users.pm,
      description: '  Improve delivery tools  ',
    });
    const dto = ProjectDtoSchema.parse(await f.lifecycle.createManual(body, randomUUID()));
    expect(dto).toMatchObject({
      customerPartyId: null,
      scope: 'Improve delivery tools',
      origin: 'manual',
    });
    expect(await f.lifecycle.get(dto.id)).toEqual(dto);
    expect((await f.readProject(dto.id)).manualReason).toBe('Improve delivery tools');
    expect((await auditOf(dto.id)).find((a) => a.action === 'project.created')?.meta).toEqual({
      reason: 'Improve delivery tools',
      source: 'manual',
    });
    const listed = await f.lifecycle.list(
      ListProjectsQuerySchema.parse({ q: 'Internal operations' }),
    );
    expect(listed.items).toContainEqual(dto);
    const customer = await f.seedCustomer();
    expect(
      (
        await f.lifecycle.list(
          ListProjectsQuerySchema.parse({ customerPartyId: customer, q: 'Internal operations' }),
        )
      ).items,
    ).toEqual([]);
    const search = new SearchService(f.db, f.caller);
    search.registerProvider(PROJECT_SEARCH);
    const found = await search.search({ q: 'Internal operations', limit: 5 });
    expect(found.groups[0]?.hits[0]).toMatchObject({ id: dto.id, href: `/projects/${dto.id}` });
    f.as('pm');
    const planned = await f.lifecycle.markPlanned(dto.id, { expectedVersion: dto.version });
    expect(planned.customerPartyId).toBeNull();
    expect(await f.systemTx((tx) => summaries(tx, f.scope, customer, dto.id))).toEqual([]);
  });

  it('does not allow a sales order or contact on an internal project', async () => {
    const order = await f.seedConfirmedSalesOrder();
    const body = { ...bodyFor(order.customerPartyId), customerPartyId: null };
    expect(
      await refusal(
        f.lifecycle.createManual({ ...body, salesOrderId: order.salesOrderId }, randomUUID()),
      ),
    ).toMatchObject({ status: 422, code: 'sales_order_customer_mismatch' });
    expect(
      await refusal(
        f.lifecycle.createManual({ ...body, customerContactId: randomUUID() }, randomUUID()),
      ),
    ).toMatchObject({ status: 422, code: 'invalid_contact' });
  });

  it('Founder and Management may create one too, without a sales order', async () => {
    const customer = await f.seedCustomer();
    for (const person of ['founder', 'management'] as const) {
      f.as(person);
      const dto = await f.lifecycle.createManual(bodyFor(customer), randomUUID());
      expect({ status: dto.status, salesOrderId: dto.salesOrderId }).toEqual({
        status: 'draft',
        salesOrderId: null,
      });
    }
  });

  it('a blank reason is refused 422 reason_required, nothing made', async () => {
    const customer = await f.seedCustomer();
    const body = bodyFor(customer, { reason: '   ' });
    expect(await refusal(f.lifecycle.createManual(body, randomUUID()))).toMatchObject({
      status: 422,
      code: 'reason_required',
    });
    expect(await projectsNamed(body.name)).toBe(0);
  });

  it('a sales order of another customer is refused 422, nothing made', async () => {
    const order = await f.seedConfirmedSalesOrder();
    const otherCustomer = await f.seedCustomer();
    const body = bodyFor(otherCustomer, { salesOrderId: order.salesOrderId });
    expect(await refusal(f.lifecycle.createManual(body, randomUUID()))).toMatchObject({
      status: 422,
      code: 'sales_order_customer_mismatch',
    });
    expect(await projectsNamed(body.name)).toBe(0);
  });

  it('a sales order that is not confirmed is refused 422, nothing made', async () => {
    const order = await f.seedConfirmedSalesOrder(undefined, { confirmed: false });
    const body = bodyFor(order.customerPartyId, { salesOrderId: order.salesOrderId });
    expect(await refusal(f.lifecycle.createManual(body, randomUUID()))).toMatchObject({
      status: 422,
      code: 'sales_order_not_confirmed',
    });
    expect(await projectsNamed(body.name)).toBe(0);
  });

  it('a role without project.create is refused 403, nothing made', async () => {
    // Precondition: the refused roles really lack the grant (the PM people hold operations_head's).
    expect(DEFAULT_ROLE_PERMISSIONS.operations_head['project.create']).toBeUndefined();
    expect(DEFAULT_ROLE_PERMISSIONS.sales['project.create']).toBeUndefined();
    const customer = await f.seedCustomer();
    for (const person of ['pm', 'sales'] as const) {
      f.as(person);
      const body = bodyFor(customer);
      expect(await refusal(f.lifecycle.createManual(body, randomUUID()))).toMatchObject({
        status: 403,
      });
      expect(await projectsNamed(body.name)).toBe(0);
    }
  });

  it('a replay of the same key answers the same project and makes no second one', async () => {
    const customer = await f.seedCustomer();
    const body = bodyFor(customer);
    const key = randomUUID();
    const first = await f.lifecycle.createManual(body, key);
    const again = await f.lifecycle.createManual(body, key);
    expect(again).toEqual(first);
    expect(await projectsNamed(body.name)).toBe(1);
    expect((await auditOf(first.id)).filter((a) => a.action === 'project.created')).toHaveLength(1);
  });
});
