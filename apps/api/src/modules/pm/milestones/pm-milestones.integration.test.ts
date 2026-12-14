// Integration tests for milestones (P5-U4 stream D) against a real Postgres (createTestDatabase: real migrations, the
// real bos_app role). Over HTTP through the production setup (configureApp, ErrorBodyFilter): create with the
// internal default and the schedule-line rules, PATCH refusals, reach. Through the service in the caller's own
// transaction, as P5-U7 will call it: the customer sign-off, its billing call through a fake DeliveryBillingPort,
// its idempotency, the evidence rules (this project's file, newest version clean), that it shares and rolls back
// with the caller's transaction, and the fail-closed refusal when no port is bound. Faked: the request caller (PmCaller) and the
// port; the route check (@Can) is asserted as metadata.
// Run: pnpm --filter @bos/api exec vitest run src/modules/pm/milestones/pm-milestones.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { MarkBillableFromDelivery, Permission } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { PM_RULE_DETAIL } from '../pm-errors';
import {
  actAs,
  buildPmTestApp,
  fakePmCaller,
  pmCallerState,
  type PmCallerState,
  pmPrincipal,
  pmPrincipalWithGrants,
  type PmSeededProject,
  type PmTestApp,
  seedPmProject,
} from '../testing/pm.fixture';
import type { DeliveryBillingPort } from './delivery-billing.port';
import { PmMilestonesController } from './pm-milestones.controller';
import { type MilestoneSignoff, PmMilestonesService } from './pm-milestones.service';
import {
  addPmDocumentVersion,
  seedPmDocument,
  type SeedScanStatus,
} from './testing/pm-documents.seed';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let a: PmSeededProject;
/** A project of the same entity whose team does not include a's people. */
let b: PmSeededProject;
/** A manual project of a's customer with no sales order. */
let orderless: string;
/** Seq 3 exists only on this order (another customer's, three lines), never on a's two-line order. */
let threeLineOrderId: string;
let state: PmCallerState;
let t: PmTestApp;

const seedActor = () => systemActor('pm-milestones-test');

function exec(scope: TxScope, query: SQL) {
  return withTx(db, scope, seedActor(), (tx) => tx.execute(query));
}

async function rowId(scope: TxScope, query: SQL): Promise<string> {
  const { rows } = await exec(scope, query);
  const id = (rows[0] as { id?: string } | undefined)?.id;
  if (id === undefined) throw new Error('expected an id');
  return id;
}

/** The fixture's order chain, for the other customer, with three lines summing to its total. */
async function seedThreeLineOrder(p: PmSeededProject, customerPartyId: string): Promise<string> {
  const { tenantId, organizationId } = p.scope;
  return withTx(db, p.scope, seedActor(), async (tx) => {
    const one = async (q: SQL) => {
      const id = (await tx.execute<{ id: string }>(q)).rows[0]?.id;
      if (id === undefined) throw new Error('expected an id');
      return id;
    };
    const opportunityId = await one(
      sql`INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${`DEAL-${randomUUID().slice(0, 8)}`},
            'Other deal', ${customerPartyId}::uuid) RETURNING id`,
    );
    const quotationId = await one(
      sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${`QT-${randomUUID().slice(0, 8)}`},
            ${customerPartyId}::uuid, ${opportunityId}::uuid) RETURNING id`,
    );
    const versionId = await one(
      sql`INSERT INTO app.quotation_versions
            (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${quotationId}::uuid, 1, 'NPR',
            '2026-11-09', '2026-12-09') RETURNING id`,
    );
    const salesOrderId = await one(
      sql`INSERT INTO app.sales_orders
            (tenant_id, organization_id, customer_party_id, quotation_id, quotation_version_id, currency,
             subtotal, discount_amount, taxable_amount, tax_amount, total, fx_rate, amount_npr, credit_days)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${customerPartyId}::uuid, ${quotationId}::uuid,
            ${versionId}::uuid, 'NPR', 1000, 0, 1000, 130, 1130, 1, 1130, 30) RETURNING id`,
    );
    for (const [index, amount] of [500, 500, 130].entries()) {
      await tx.execute(sql`INSERT INTO app.billing_schedule_lines
            (tenant_id, organization_id, sales_order_id, seq, label, "trigger", amount, amount_npr)
          VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${salesOrderId}::uuid, ${index + 1},
            ${`Line ${index + 1}`}, 'milestone', ${amount}, ${amount})`);
    }
    return salesOrderId;
  });
}

async function customerOfOrder(p: PmSeededProject, salesOrderId: string): Promise<string> {
  const { rows } = await exec(
    p.scope,
    sql`SELECT customer_party_id AS id FROM app.sales_orders WHERE id = ${salesOrderId}::uuid`,
  );
  return (rows[0] as { id: string }).id;
}

const pmo = () => pmPrincipal('pmo', { scope: a.scope, userId: a.pmUserId });
const base = (projectId = a.projectId) => `/v1/pm/projects/${projectId}/milestones`;

function expectRule(res: request.Response, status: number, rule: string): void {
  expect(res.status, res.text).toBe(status);
  expect(
    (res.body as { error: { details?: Record<string, unknown> } }).error.details,
  ).toMatchObject({ [PM_RULE_DETAIL]: rule });
}

async function createMilestone(body: Record<string, unknown>, projectId = a.projectId) {
  const res = await request(t.baseUrl)
    .post(base(projectId))
    .send({ title: `Milestone ${randomUUID().slice(0, 6)}`, ...body });
  return res;
}

async function milestoneRow(id: string) {
  const { rows } = await exec(
    a.scope,
    sql`SELECT status, billing_status, billable_marked_at, signed_off_at, signed_off_by, sign_off_document_id,
          version FROM app.project_milestones WHERE id = ${id}::uuid`,
  );
  return rows[0] as {
    status: string;
    billing_status: string;
    billable_marked_at: Date | null;
    signed_off_at: Date | null;
    signed_off_by: string | null;
    sign_off_document_id: string | null;
    version: number;
  };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  db = drizzle({ client: appPool });
  a = await seedPmProject(appPool, db);
  b = await seedPmProject(appPool, db, { scope: a.scope, name: 'Office move' });
  threeLineOrderId = await seedThreeLineOrder(a, await customerOfOrder(a, a.otherSalesOrderId));
  orderless = await rowId(
    a.scope,
    sql`INSERT INTO app.projects
          (tenant_id, organization_id, code, name, origin, type, customer_party_id, project_manager_user_id,
           manual_reason)
        VALUES (${a.scope.tenantId}::uuid, ${a.scope.organizationId}::uuid, ${`PRJ-${randomUUID().slice(0, 8)}`},
          'No order yet', 'manual', 'service', ${a.customerPartyId}::uuid, ${a.pmUserId}::uuid,
          'Pre-sales pilot') RETURNING id`,
  );

  state = pmCallerState(pmo());
  t = await buildPmTestApp({
    db,
    callerState: state,
    controllers: [PmMilestonesController],
    providers: [PmMilestonesService],
  });
});

afterAll(async () => {
  await t?.close();
  await appPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  actAs(state, pmo());
});

describe('route permissions', () => {
  it('reads need project.read and writes project.milestone.write', () => {
    const reflector = new Reflector();
    const proto = PmMilestonesController.prototype;
    const expected: [keyof PmMilestonesController, Permission][] = [
      ['list', 'project.read'],
      ['get', 'project.read'],
      ['create', 'project.milestone.write'],
      ['update', 'project.milestone.write'],
    ];
    for (const [handler, permission] of expected) {
      expect(reflector.get<Permission>(CAN_KEY, proto[handler]), handler).toBe(permission);
    }
  });
});

describe('POST milestones', () => {
  it('keeps a milestone internal unless the caller shows it, numbers it and stores its deliverables', async () => {
    const first = await createMilestone({
      deliverables: [{ title: 'Wireframes', dueDate: '2026-12-15' }, { title: 'Style guide' }],
    });
    expect(first.status, first.text).toBe(201);
    const second = await createMilestone({ customerVisible: true });
    expect(second.status, second.text).toBe(201);

    const one = first.body as {
      id: string;
      seq: number;
      customerVisible: boolean;
      requiresCustomerSignOff: boolean;
      status: string;
      deliverables: { title: string; status: string; dueDate: string | null }[];
    };
    expect(one.customerVisible).toBe(false);
    expect(one.requiresCustomerSignOff).toBe(true);
    expect(one.status).toBe('planned');
    expect(one.deliverables.map((d) => [d.title, d.status, d.dueDate])).toEqual([
      ['Wireframes', 'pending', '2026-12-15'],
      ['Style guide', 'pending', null],
    ]);
    expect((second.body as { seq: number }).seq).toBe(one.seq + 1);
    expect((await milestoneRow(one.id)).billing_status).toBe('not_billing');

    const list = await request(t.baseUrl).get(base());
    expect(list.status, list.text).toBe(200);
    const items = (list.body as { items: { id: string; seq: number }[] }).items;
    expect(items.map((m) => m.seq)).toEqual([...items.map((m) => m.seq)].sort((x, y) => x - y));
    expect(items.map((m) => m.id)).toContain(one.id);
  });

  it("links a line of the project's own order as pending, and refuses the same line twice", async () => {
    const linked = await createMilestone({ salesOrderScheduleLineSeq: a.scheduleLineSeqs[0] });
    expect(linked.status, linked.text).toBe(201);
    const body = linked.body as { id: string; salesOrderScheduleLineSeq: number };
    expect(body.salesOrderScheduleLineSeq).toBe(a.scheduleLineSeqs[0]);
    expect((await milestoneRow(body.id)).billing_status).toBe('pending');

    expectRule(
      await createMilestone({ salesOrderScheduleLineSeq: a.scheduleLineSeqs[0] }),
      422,
      'schedule_line_taken',
    );
  });

  it("refuses a line that exists only on another customer's order (seq 3 of a three-line order)", async () => {
    const { rows } = await exec(
      a.scope,
      sql`SELECT count(*)::int AS n FROM app.billing_schedule_lines
          WHERE sales_order_id = ${threeLineOrderId}::uuid AND seq = 3`,
    );
    expect((rows[0] as { n: number }).n).toBe(1);
    expectRule(
      await createMilestone({ salesOrderScheduleLineSeq: 3 }),
      422,
      'schedule_line_not_found',
    );
  });

  it("refuses a T&M order's time budget line: approved hours bill it, never a sign-off (C22)", async () => {
    const seq = a.scheduleLineSeqs[1];
    const setTrigger = (trigger: string) =>
      exec(
        a.scope,
        sql`UPDATE app.billing_schedule_lines SET trigger = ${trigger}
            WHERE sales_order_id = (SELECT sales_order_id FROM app.projects WHERE id = ${a.projectId}::uuid)
              AND seq = ${seq}`,
      );
    const { rows } = await exec(
      a.scope,
      sql`SELECT trigger FROM app.billing_schedule_lines
          WHERE sales_order_id = (SELECT sales_order_id FROM app.projects WHERE id = ${a.projectId}::uuid)
            AND seq = ${seq}`,
    );
    const before = (rows[0] as { trigger: string }).trigger;
    await setTrigger('time');
    try {
      expectRule(
        await createMilestone({ salesOrderScheduleLineSeq: seq }),
        422,
        'schedule_line_is_time',
      );
    } finally {
      await setTrigger(before);
    }
  });

  it('refuses a schedule line on a milestone that takes no customer sign-off', async () => {
    expectRule(
      await createMilestone({
        requiresCustomerSignOff: false,
        salesOrderScheduleLineSeq: a.scheduleLineSeqs[1],
      }),
      422,
      'billing_needs_customer_sign_off',
    );
    const { rows } = await exec(
      a.scope,
      sql`SELECT count(*)::int AS n FROM app.project_milestones
          WHERE project_id = ${a.projectId}::uuid AND sales_order_schedule_line_seq = ${a.scheduleLineSeqs[1]}`,
    );
    expect((rows[0] as { n: number }).n).toBe(0);
  });

  it('refuses a schedule line on a project that has no sales order', async () => {
    expectRule(
      await createMilestone({ salesOrderScheduleLineSeq: 1 }, orderless),
      422,
      'project_has_no_sales_order',
    );
    const plain = await createMilestone({}, orderless);
    expect(plain.status, plain.text).toBe(201);
  });

  it('answers an own-grant caller off the team 404 on reads and 403 on writes', async () => {
    actAs(
      state,
      pmPrincipalWithGrants(
        [
          ['project.read', 'own'],
          ['project.milestone.write', 'own'],
        ],
        { scope: a.scope, userId: b.pmUserId },
      ),
    );
    expect((await request(t.baseUrl).get(base())).status).toBe(404);
    expect((await createMilestone({})).status).toBe(403);
  });
});

describe('PATCH milestones', () => {
  it('updates with the right version, 409 on a stale one, and refuses to set accepted', async () => {
    const created = (await createMilestone({})).body as { id: string; version: number };
    const url = `${base()}/${created.id}`;

    const ok = await request(t.baseUrl)
      .patch(url)
      .send({ expectedVersion: created.version, customerVisible: true, status: 'in_progress' });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body).toMatchObject({
      customerVisible: true,
      status: 'in_progress',
      version: created.version + 1,
    });

    const stale = await request(t.baseUrl)
      .patch(url)
      .send({ expectedVersion: created.version, title: 'Late edit' });
    expect(stale.status, stale.text).toBe(409);

    expectRule(
      await request(t.baseUrl)
        .patch(url)
        .send({ expectedVersion: created.version + 1, status: 'accepted' }),
      422,
      'accepted_only_by_sign_off',
    );
  });

  it('lets staff accept a milestone that takes no sign-off and bills nothing, version-checked, with no sign-off data', async () => {
    const created = (await createMilestone({ requiresCustomerSignOff: false })).body as {
      id: string;
      version: number;
    };
    const url = `${base()}/${created.id}`;

    const stale = await request(t.baseUrl)
      .patch(url)
      .send({ expectedVersion: created.version + 1, status: 'accepted' });
    expect(stale.status, stale.text).toBe(409);

    const ok = await request(t.baseUrl)
      .patch(url)
      .send({ expectedVersion: created.version, status: 'accepted' });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body).toMatchObject({ status: 'accepted', version: created.version + 1 });
    expect(await milestoneRow(created.id)).toMatchObject({
      status: 'accepted',
      billing_status: 'not_billing',
      billable_marked_at: null,
      signed_off_at: null,
      signed_off_by: null,
      sign_off_document_id: null,
    });

    expectRule(
      await request(t.baseUrl)
        .patch(url)
        .send({ expectedVersion: created.version + 1, title: 'Renamed' }),
      422,
      'milestone_accepted',
    );
  });

  it('refuses to accept a cancelled milestone until it is reopened', async () => {
    const created = (await createMilestone({ requiresCustomerSignOff: false })).body as {
      id: string;
      version: number;
    };
    const url = `${base()}/${created.id}`;
    const cancelled = await request(t.baseUrl)
      .patch(url)
      .send({ expectedVersion: created.version, status: 'cancelled' });
    expect(cancelled.status, cancelled.text).toBe(200);

    expectRule(
      await request(t.baseUrl)
        .patch(url)
        .send({ expectedVersion: created.version + 1, status: 'accepted' }),
      422,
      'milestone_cancelled',
    );
    expect(await milestoneRow(created.id)).toMatchObject({ status: 'cancelled' });
  });
});

describe('recordMilestoneCustomerSignoff', () => {
  const port = {
    markBillableFromDelivery: vi.fn<DeliveryBillingPort['markBillableFromDelivery']>(),
  };

  function service(billing: DeliveryBillingPort | undefined): PmMilestonesService {
    return new PmMilestonesService(db, fakePmCaller(state), billing);
  }

  function signOff(svc: PmMilestonesService, input: MilestoneSignoff) {
    return withTx(db, a.scope, systemActor('portal-sign-off-test'), (tx) =>
      svc.recordMilestoneCustomerSignoff(tx, a.scope, input),
    );
  }

  async function visibleMilestone(lineSeq: number | null): Promise<string> {
    const res = await createMilestone({
      customerVisible: true,
      ...(lineSeq === null ? {} : { salesOrderScheduleLineSeq: lineSeq }),
    });
    expect(res.status, res.text).toBe(201);
    const id = (res.body as { id: string }).id;
    await exec(
      a.scope,
      sql`UPDATE app.project_milestones SET status = 'delivered' WHERE id = ${id}::uuid`,
    );
    return id;
  }

  async function doc(status: SeedScanStatus = 'clean'): Promise<string> {
    return (
      await seedPmDocument(
        db,
        a.scope,
        { ownerType: 'project_shared_document', ownerId: a.projectId },
        status,
      )
    ).documentId;
  }

  async function refusal(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('expected a refusal');
  }

  function ruleOf(error: unknown): unknown {
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    return (
      (error as UnprocessableEntityException).getResponse() as { details: Record<string, unknown> }
    ).details[PM_RULE_DETAIL];
  }

  beforeEach(() => {
    port.markBillableFromDelivery.mockReset().mockResolvedValue(undefined);
  });

  it('refuses a sign-off before the milestone is delivered (409 milestone_not_delivered) and changes nothing', async () => {
    const created = await createMilestone({ customerVisible: true });
    expect(created.status, created.text).toBe(201);
    const milestoneId = (created.body as { id: string }).id;
    for (const status of ['planned', 'in_progress'] as const) {
      if (status === 'in_progress') {
        await exec(
          a.scope,
          sql`UPDATE app.project_milestones SET status = 'in_progress' WHERE id = ${milestoneId}::uuid`,
        );
      }
      const before = await milestoneRow(milestoneId);
      const refused = await refusal(
        signOff(service(port), {
          milestoneId,
          signoffDocumentId: await doc(),
          actorUserId: a.memberUserIds[0],
        }),
      );
      expect(refused).toBeInstanceOf(ConflictException);
      expect((refused as ConflictException).getStatus()).toBe(409);
      expect((refused as ConflictException).getResponse()).toMatchObject({
        code: 'milestone_not_delivered',
      });
      expect(await milestoneRow(milestoneId)).toEqual(before);
      expect(before).toMatchObject({ status, signed_off_at: null });
      expect(port.markBillableFromDelivery).not.toHaveBeenCalled();
    }
  });

  it('marks the line billable once through the port with the contract payload, and is idempotent', async () => {
    // Line 2: line 1 is linked by the POST test above.
    const milestoneId = await visibleMilestone(a.scheduleLineSeqs[1]);
    const documentId = await doc();
    const svc = service(port);

    const accepted = await signOff(svc, {
      milestoneId,
      signoffDocumentId: documentId,
      actorUserId: a.memberUserIds[0],
    });
    expect(accepted.status).toBe('accepted');
    expect(accepted.billableMarkedAt).not.toBeNull();
    expect(port.markBillableFromDelivery).toHaveBeenCalledTimes(1);
    const [, payload, actorUserId] = port.markBillableFromDelivery.mock.calls[0]!;
    expect(payload).toEqual({
      salesOrderId: a.salesOrderId,
      scheduleLineSeq: a.scheduleLineSeqs[1],
      projectId: a.projectId,
      milestoneId,
      trigger: 'milestone_sign_off',
      evidenceDocumentIds: [documentId],
      waiverApprovalRequestId: null,
      idempotencyKey: `milestone-sign-off:${milestoneId}`,
    } satisfies MarkBillableFromDelivery);
    expect(actorUserId).toBe(a.memberUserIds[0]);

    const row = await milestoneRow(milestoneId);
    expect(row).toMatchObject({
      status: 'accepted',
      billing_status: 'billable',
      signed_off_by: a.memberUserIds[0],
      sign_off_document_id: documentId,
    });
    expect(row.billable_marked_at).not.toBeNull();
    expect(row.signed_off_at).not.toBeNull();

    const again = await signOff(svc, {
      milestoneId,
      signoffDocumentId: documentId,
      actorUserId: a.memberUserIds[0],
    });
    expect(again.version).toBe(accepted.version);
    expect(port.markBillableFromDelivery).toHaveBeenCalledTimes(1);

    expect(
      ruleOf(
        await refusal(
          signOff(svc, {
            milestoneId,
            signoffDocumentId: await doc(),
            actorUserId: a.memberUserIds[0],
          }),
        ),
      ),
    ).toBe('milestone_accepted');

    // An accepted milestone is frozen for staff edits.
    expectRule(
      await request(t.baseUrl)
        .patch(`${base()}/${milestoneId}`)
        .send({ expectedVersion: row.version, title: 'Renamed' }),
      422,
      'milestone_accepted',
    );
  });

  it('fails closed on a billing milestone when no port is bound, and changes nothing', async () => {
    // A fresh project: a's two lines are both linked by now.
    const c = await seedPmProject(appPool, db, { scope: a.scope, name: 'Shop fit-out' });
    const res = await createMilestone(
      { customerVisible: true, salesOrderScheduleLineSeq: c.scheduleLineSeqs[0] },
      c.projectId,
    );
    expect(res.status, res.text).toBe(201);
    const milestoneId = (res.body as { id: string }).id;
    await exec(
      a.scope,
      sql`UPDATE app.project_milestones SET status = 'delivered' WHERE id = ${milestoneId}::uuid`,
    );
    const before = await milestoneRow(milestoneId);
    const documentId = (
      await seedPmDocument(db, a.scope, {
        ownerType: 'project_shared_document',
        ownerId: c.projectId,
      })
    ).documentId;

    await expect(
      signOff(service(undefined), {
        milestoneId,
        signoffDocumentId: documentId,
        actorUserId: c.memberUserIds[0],
      }),
    ).rejects.toThrow(/no DeliveryBillingPort is bound/);
    expect(await milestoneRow(milestoneId)).toEqual(before);
  });

  it('accepts a milestone without a schedule line with no port and no billing', async () => {
    const milestoneId = await visibleMilestone(null);
    const accepted = await signOff(service(undefined), {
      milestoneId,
      signoffDocumentId: await doc(),
      actorUserId: a.memberUserIds[0],
    });
    expect(accepted.status).toBe('accepted');
    expect(accepted.billableMarkedAt).toBeNull();
    expect((await milestoneRow(milestoneId)).billing_status).toBe('not_billing');
  });

  it('refuses an internal milestone, a document that never passed the scan, and one outside the project', async () => {
    const svc = service(port);
    const internal = (await createMilestone({})).body as { id: string };
    expect(
      ruleOf(
        await refusal(
          signOff(svc, {
            milestoneId: internal.id,
            signoffDocumentId: await doc(),
            actorUserId: a.memberUserIds[0],
          }),
        ),
      ),
    ).toBe('milestone_not_customer_visible');

    const visible = await visibleMilestone(null);
    for (const status of ['quarantined', 'infected'] as const) {
      expect(
        ruleOf(
          await refusal(
            signOff(svc, {
              milestoneId: visible,
              signoffDocumentId: await doc(status),
              actorUserId: a.memberUserIds[0],
            }),
          ),
        ),
      ).toBe('sign_off_document_not_clean');
    }

    // Another tenant's file is not even found in this scope: answered like any file outside the project.
    const foreign = await seedPmProject(appPool, db);
    const foreignDoc = await seedPmDocument(db, foreign.scope, {
      ownerType: 'project_shared_document',
      ownerId: foreign.projectId,
    });
    expect(
      ruleOf(
        await refusal(
          signOff(svc, {
            milestoneId: visible,
            signoffDocumentId: foreignDoc.documentId,
            actorUserId: a.memberUserIds[0],
          }),
        ),
      ),
    ).toBe('sign_off_document_not_in_project');
    expect((await milestoneRow(visible)).status).toBe('delivered');
    expect(port.markBillableFromDelivery).not.toHaveBeenCalled();
  });

  describe('on a billing milestone of a fresh project', () => {
    /** Its own two schedule lines: a's are linked by the tests above. */
    let d: PmSeededProject;

    beforeAll(async () => {
      d = await seedPmProject(appPool, db, { scope: a.scope, name: 'Data migration' });
    });

    async function billingMilestone(lineSeq: number): Promise<string> {
      const res = await createMilestone(
        { customerVisible: true, salesOrderScheduleLineSeq: lineSeq },
        d.projectId,
      );
      expect(res.status, res.text).toBe(201);
      const id = (res.body as { id: string }).id;
      await exec(
        a.scope,
        sql`UPDATE app.project_milestones SET status = 'delivered' WHERE id = ${id}::uuid`,
      );
      return id;
    }

    async function workItemOf(p: PmSeededProject): Promise<string> {
      return rowId(
        p.scope,
        sql`INSERT INTO app.pm_work_items (tenant_id, organization_id, project_id, sequence_id, name, state_id)
            VALUES (${p.scope.tenantId}::uuid, ${p.scope.organizationId}::uuid, ${p.projectId}::uuid,
              (SELECT COALESCE(MAX(sequence_id), 0) + 1 FROM app.pm_work_items WHERE project_id = ${p.projectId}::uuid),
              'Sign the delivery note', ${p.states.unstarted}::uuid)
            RETURNING id`,
      );
    }

    it("refuses another project's clean file and a file whose newest version is infected, before the port", async () => {
      const milestoneId = await billingMilestone(d.scheduleLineSeqs[0]);
      const before = await milestoneRow(milestoneId);
      const svc = service(port);
      const attempt = (signoffDocumentId: string) =>
        refusal(signOff(svc, { milestoneId, signoffDocumentId, actorUserId: d.memberUserIds[0] }));

      // b: the same entity, another customer. Its files are clean, and still not this project's evidence.
      const otherProject = await seedPmDocument(db, a.scope, {
        ownerType: 'project_shared_document',
        ownerId: b.projectId,
      });
      const otherItem = await seedPmDocument(db, a.scope, {
        ownerType: 'pm_work_item',
        ownerId: await workItemOf(b),
      });
      for (const { documentId } of [otherProject, otherItem]) {
        expect(ruleOf(await attempt(documentId))).toBe('sign_off_document_not_in_project');
      }

      // Version 1 clean (current_version_id stays on it), version 2 infected: the newest is what a download serves.
      const own = await seedPmDocument(db, a.scope, {
        ownerType: 'project_shared_document',
        ownerId: d.projectId,
      });
      await addPmDocumentVersion(db, a.scope, own.documentId, 'infected');
      expect(ruleOf(await attempt(own.documentId))).toBe('sign_off_document_not_clean');

      expect(port.markBillableFromDelivery).not.toHaveBeenCalled();
      expect(await milestoneRow(milestoneId)).toEqual(before);

      // A clean file of one of the project's own work items is evidence.
      const itemDoc = await seedPmDocument(db, a.scope, {
        ownerType: 'pm_work_item',
        ownerId: await workItemOf(d),
      });
      const accepted = await signOff(svc, {
        milestoneId,
        signoffDocumentId: itemDoc.documentId,
        actorUserId: d.memberUserIds[0],
      });
      expect(accepted.status).toBe('accepted');
      expect(port.markBillableFromDelivery).toHaveBeenCalledTimes(1);
    });

    it("runs in the caller's transaction: the port gets that tx, and a rollback undoes the acceptance", async () => {
      const milestoneId = await billingMilestone(d.scheduleLineSeqs[1]);
      const before = await milestoneRow(milestoneId);
      const { documentId } = await seedPmDocument(db, a.scope, {
        ownerType: 'project_shared_document',
        ownerId: d.projectId,
      });
      const svc = service(port);
      let callerTx: unknown;
      let inside: string | undefined;

      await expect(
        withTx(db, a.scope, systemActor('portal-sign-off-test'), async (tx) => {
          callerTx = tx;
          const accepted = await svc.recordMilestoneCustomerSignoff(tx, a.scope, {
            milestoneId,
            signoffDocumentId: documentId,
            actorUserId: d.memberUserIds[0],
          });
          inside = accepted.status;
          throw new Error('the portal step after the sign-off failed');
        }),
      ).rejects.toThrow('the portal step after the sign-off failed');

      expect(inside).toBe('accepted');
      expect(port.markBillableFromDelivery).toHaveBeenCalledTimes(1);
      expect(port.markBillableFromDelivery.mock.calls[0]![0]).toBe(callerTx);
      // Read in a fresh transaction: nothing of the sign-off survived the caller's rollback.
      expect(await milestoneRow(milestoneId)).toEqual(before);
      expect(before.status).toBe('delivered');
    });
  });
});
