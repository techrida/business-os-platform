import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  createPortalUser,
  users,
  billingScheduleLines,
  projectMilestones,
  projects,
  salesOrders,
  uatWaivers,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  PortalUatSessionSchema,
  type UatObservationInput,
  type UatSignOffBody,
} from '@bos/contracts';
import { UnprocessableEntityException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { beforeAll, afterAll, afterEach, it, expect, vi } from 'vitest';
import { dbBusyKindOf } from '../../platform/db/busy';
import { DocumentsService } from '../../platform/documents/documents.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { UAT_WAIVER_WORKFLOW_SPEC } from '../access-settings/access-catalogue';
import { LedgerService } from '../ledger/ledger.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { addPmDocumentVersion, seedPmDocument } from '../pm/milestones/testing/pm-documents.seed';
import { createProjectsFixture, type ProjectsFixture } from '../projects/test/projects.fixture';
import { ACT_TX_TRIES } from '../approvals/requests.service';
import { UatService } from './uat.service';
import { UatModule } from './uat.module';
import { UatWaiverApprovalSubject } from './uat-waiver.subject';
vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 });
let database: TestDatabase,
  appPool: Pool,
  ownerPool: Pool,
  f: ProjectsFixture,
  service: UatService,
  sales: SalesOrdersService,
  documents: DocumentsService,
  uatModule: UatModule;
beforeAll(async () => {
  database = await createTestDatabase();
  appPool = new Pool({ connectionString: database.appNoRlsUrl });
  ownerPool = new Pool({ connectionString: database.ownerUrl });
  const db = drizzle({ client: appPool });
  f = await createProjectsFixture({ db, ownerPool });
  await f.publishWorkflow('uat_waiver', 'UAT waiver', UAT_WAIVER_WORKFLOW_SPEC);
  sales = new SalesOrdersService(
    db,
    new SettingsService(db),
    f.numbering,
    f.audit,
    new LedgerService(),
    f.caller,
  );
  service = new UatService(
    db,
    f.caller,
    f.lifecycle,
    sales,
    f.approvals,
    new NotifyService(db, {} as never, {} as never, {} as never),
  );
  // The removal test exercises the real owner policy with an authorized staff caller.
  documents = new DocumentsService(
    db,
    {} as never,
    {} as never,
    {} as never,
    { assert: vi.fn() },
    f.audit,
  );
  uatModule = new UatModule(db, documents, f.approvals, f.lifecycle, sales, f.audit);
  uatModule.onModuleInit();
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  try {
    await Promise.all([appPool?.end(), ownerPool?.end()]);
  } finally {
    await database?.drop();
  }
});

async function signedDocument(sessionId: string) {
  const { documentId } = await seedPmDocument(f.db, f.scope, {
    ownerType: 'uat_package',
    ownerId: sessionId,
  });
  return documentId;
}

async function sent(billing = true, trigger: 'uat' | 'delivery' = 'uat', customerVisible = false) {
  f.as('pmo');
  const customerPartyId = await f.seedCustomer();
  const order = billing ? await f.seedConfirmedSalesOrder(customerPartyId) : null;
  const { projectId } = await f.seedProject('active', {
    customerPartyId,
    salesOrderId: order?.salesOrderId ?? null,
  });
  const milestoneId = randomUUID();
  if (order)
    await f.systemTx(async (tx) => {
      await tx
        .update(billingScheduleLines)
        .set({ trigger })
        .where(
          and(
            eq(billingScheduleLines.salesOrderId, order.salesOrderId),
            eq(billingScheduleLines.seq, 2),
          ),
        );
      await tx.insert(projectMilestones).values({
        ...f.scope,
        id: milestoneId,
        projectId,
        seq: 1,
        title: 'Delivery',
        customerVisible,
        salesOrderId: order.salesOrderId,
        salesOrderScheduleLineSeq: 2,
        billingStatus: 'pending',
      });
    });
  const { documentId } = await seedPmDocument(f.db, f.scope, {
    ownerType: 'project_shared_document',
    ownerId: projectId,
  });
  const draft = await service.create({
    projectId,
    milestoneId: order ? milestoneId : null,
    title: 'Acceptance',
    testCases: [{ title: 'Customer walkthrough' }],
    documentIds: [documentId],
  });
  const session = await service.send(draft.id, draft.version);
  return {
    sessionId: session.id,
    customerPartyId,
    expectedVersion: session.version,
    milestoneId,
    projectId,
    signedDocumentId: await signedDocument(session.id),
  };
}
type Sent = Awaited<ReturnType<typeof sent>>;
const obs = (severity: UatObservationInput['severity'] = 'critical'): UatObservationInput => ({
  description: 'Observed in customer test',
  severity,
  documentIds: [],
});
function decide(
  s: Omit<Sent, 'signedDocumentId'> & { signedDocumentId: string | null },
  decision: UatSignOffBody['decision'],
  observations: UatObservationInput[] = [],
) {
  return f.projectTx((tx) =>
    service.recordCustomerUatDecision(
      tx,
      f.scope,
      { kind: 'user', id: f.users.sales, correlationId: randomUUID() },
      { ...s, decision, observations },
    ),
  );
}
async function milestone(id: string) {
  return f.systemTx(
    async (tx) =>
      (await tx.select().from(projectMilestones).where(eq(projectMilestones.id, id)))[0],
  );
}
async function request(s: Sent, observationIds: string[]) {
  const { version } = await service.get(s.sessionId);
  return service.requestWaiver(s.sessionId, {
    observationIds,
    reason: 'Customer approved remediation plan',
    expectedVersion: version,
  });
}
async function act(id: string, action: 'approve' | 'return' | 'reject', key = randomUUID()) {
  f.as('management');
  const { version } = await f.approvals.get(id);
  return f.approvals.act(
    id,
    { action, expectedVersion: version, comment: 'Reviewed with customer' },
    key,
  );
}
it('registers both owners once and rejects duplicate registrations', () => {
  expect(() => uatModule.onModuleInit()).toThrow(/uat_package.*already registered/);
  expect(() =>
    f.approvals.registerSubject(new UatWaiverApprovalSubject(f.lifecycle, sales, f.audit)),
  ).toThrow(/uat_waiver.*already registered/);
});
it('refuses to send and names the evidence file by its current version', async () => {
  f.as('pmo');
  const { projectId } = await f.seedProject('active');
  const { documentId } = await seedPmDocument(f.db, f.scope, {
    ownerType: 'project_shared_document',
    ownerId: projectId,
  });
  const draft = await service.create({
    projectId,
    milestoneId: null,
    title: 'Acceptance',
    testCases: [{ title: 'Customer walkthrough' }],
    documentIds: [documentId],
  });
  const versionId = await addPmDocumentVersion(f.db, f.scope, documentId, 'quarantined');
  await f.systemTx((tx) =>
    tx.execute(sql`UPDATE app.document_versions SET status = 'rejected' WHERE id = ${versionId}`),
  );
  const failure = await service.send(draft.id, draft.version).catch((err: unknown) => err);
  expect(failure).toBeInstanceOf(UnprocessableEntityException);
  expect((failure as UnprocessableEntityException).getResponse()).toMatchObject({
    code: 'invalid_evidence_document',
  });
  expect(
    ((failure as UnprocessableEntityException).getResponse() as { message: string }).message,
  ).toContain('signed-1.pdf');
  expect(
    ((failure as UnprocessableEntityException).getResponse() as { message: string }).message,
  ).not.toContain('signed-2.pdf');
  expect(await service.get(draft.id)).toMatchObject({ status: 'draft', version: draft.version });
});

it('sends through the lifecycle and reverts rejection without billing', async () => {
  const start = vi.spyOn(f.lifecycle, 'transitionToUat'),
    revert = vi.spyOn(f.lifecycle, 'revertFromUatToActive'),
    bill = vi.spyOn(sales, 'markBillableFromDelivery');
  const s = await sent();
  expect(start).toHaveBeenCalledTimes(1);
  expect((await f.readProject(s.projectId)).status).toBe('uat');
  expect((await decide(s, 'reject', [obs()])).status).toBe('rejected');
  expect(revert).toHaveBeenCalledTimes(1);
  expect((await f.readProject(s.projectId)).status).toBe('active');
  expect(bill).not.toHaveBeenCalled();
});
it('bills clean acceptance once and refuses a repeated decision', async () => {
  const bill = vi.spyOn(sales, 'markBillableFromDelivery');
  const s = await sent();
  await decide(s, 'accept');
  await expect(decide(s, 'accept')).rejects.toThrow();
  expect(bill).toHaveBeenCalledTimes(1);
  expect(await milestone(s.milestoneId)).toMatchObject({ billingStatus: 'billable' });
});
it.each(['fixed', 'closed'] as const)(
  'defers billing until the final critical observation is %s',
  async (status) => {
    const bill = vi.spyOn(sales, 'markBillableFromDelivery'),
      s = await sent();
    await decide(s, 'accept_with_observations', [obs(), obs()]);
    let session = await service.get(s.sessionId);
    for (const o of session.observations) {
      expect(bill).not.toHaveBeenCalled();
      session = await service.resolveObservation(s.sessionId, o.id, status, session.version);
    }
    expect(bill).toHaveBeenCalledTimes(1);
    expect(await milestone(s.milestoneId)).toMatchObject({ billingStatus: 'billable' });
  },
);
it.each(['reject', 'return'] as const)(
  'releases a %s waiver for a new request and applies approval exactly once',
  async (action) => {
    const bill = vi.spyOn(sales, 'markBillableFromDelivery'),
      closure = vi.spyOn(f.lifecycle, 'markClosureItemWaived'),
      s = await sent();
    const session = await decide(s, 'accept_with_observations', [obs(), obs('minor'), obs()]);
    const critical = session.observations.filter((o) => o.severity === 'critical'),
      minor = session.observations.find((o) => o.severity === 'minor')!;
    await service.resolveObservation(
      s.sessionId,
      critical[1]!.id,
      'fixed',
      (await service.get(s.sessionId)).version,
    );
    for (const id of [minor.id, critical[1]!.id, randomUUID()])
      await expect(request(s, [id])).rejects.toMatchObject({
        status: 422,
        response: { code: 'invalid_waiver_observation' },
      });
    const ids = [critical[0]!.id];
    const first = await request(s, ids);
    await expect(request(s, ids)).rejects.toMatchObject({
      status: 409,
      response: { code: 'waiver_already_pending' },
    });
    await act(first.approvalRequestId, action);
    f.as('pmo');
    expect((await service.get(s.sessionId)).observations.find((o) => o.id === ids[0])?.status).toBe(
      'open',
    );
    expect(bill).not.toHaveBeenCalled();
    const second = await request(s, ids);
    expect(Number(second.amountNpr)).toBe(565);
    expect(second.waiverId).not.toBe(first.waiverId);
    f.as('management');
    const approval = await f.approvals.get(second.approvalRequestId);
    expect(approval.steps.map((step) => step.roleKey)).toEqual(['management']);
    const body = { action: 'approve' as const, expectedVersion: approval.version },
      key = randomUUID();
    await f.approvals.act(second.approvalRequestId, body, key);
    await f.approvals.act(second.approvalRequestId, body, key);
    f.as('pmo');
    expect(
      (await service.get(s.sessionId)).observations.find((o) => o.id === ids[0]),
    ).toMatchObject({ status: 'waived', waiverApprovalRequestId: second.approvalRequestId });
    expect(bill).toHaveBeenCalledTimes(1);
    expect(bill.mock.calls[0]?.[3]).toMatchObject({
      trigger: 'waiver_approved',
      waiverApprovalRequestId: second.approvalRequestId,
    });
    expect(closure).toHaveBeenCalledTimes(1);
    expect(
      (
        await ownerPool.query(
          'SELECT state FROM app.project_closure_checklists WHERE project_id=$1 AND item=$2',
          [s.projectId, 'uat_signed_off'],
        )
      ).rows[0],
    ).toEqual({ state: 'waived' });
    expect(await milestone(s.milestoneId)).toMatchObject({ billingStatus: 'billable' });
  },
);
it.each([
  { value: '1200000.00', advance: '1000000.00', roles: ['management', 'founder'] },
  { value: '800000.00', advance: '600000.00', roles: ['management'] },
])(
  'routes a waiver on the NPR $value contract with NPR 200000 unblocked',
  async ({ value, advance, roles }) => {
    const s = await sent();
    const orderId = (await milestone(s.milestoneId))!.salesOrderId!;
    await f.systemTx(async (tx) => {
      await tx
        .update(projects)
        .set({ contractValue: value, contractValueNpr: value })
        .where(eq(projects.id, s.projectId));
      await tx
        .update(salesOrders)
        .set({
          subtotal: value,
          taxableAmount: value,
          taxAmount: '0',
          total: value,
          amountNpr: value,
        })
        .where(eq(salesOrders.id, orderId));
      for (const [seq, amount] of [
        [1, advance],
        [2, '200000.00'],
      ] as const)
        await tx
          .update(billingScheduleLines)
          .set({ amount, amountNpr: amount })
          .where(
            and(eq(billingScheduleLines.salesOrderId, orderId), eq(billingScheduleLines.seq, seq)),
          );
    });
    const session = await decide(s, 'accept_with_observations', [obs()]);
    const waiver = await request(s, [session.observations[0]!.id]);
    expect(waiver.amountNpr).toBe(value);
    f.as('management');
    const detail = await f.approvals.get(waiver.approvalRequestId);
    expect(detail.steps.map((step) => step.roleKey)).toEqual(roles);
  },
);
it('routes a manual project without a contract or billing to Management', async () => {
  const s = await sent(false);
  const session = await decide(s, 'accept_with_observations', [obs()]);
  const waiver = await request(s, [session.observations[0]!.id]);
  expect(waiver.amountNpr).toBe('0.00');
  f.as('management');
  const detail = await f.approvals.get(waiver.approvalRequestId);
  expect(detail.steps.map((step) => step.roleKey)).toEqual(['management']);
});
it.each(['pmo', 'founder'] as const)(
  'routes a high value waiver requested by %s',
  async (person) => {
    const s = await sent(false);
    await f.systemTx((tx) =>
      tx
        .update(projects)
        .set({ contractValue: '1000000.01', contractValueNpr: '1000000.01' })
        .where(eq(projects.id, s.projectId)),
    );
    const session = await decide(s, 'accept_with_observations', [obs()]);
    f.as(person);
    f.approverRoles.management = [f.users.management, f.users.otherPm];
    const w = await request(s, [session.observations[0]!.id]);
    expect(w.amountNpr).toBe('1000000.01');
    f.as('management');
    const detail = await f.approvals.get(w.approvalRequestId);
    expect(detail.steps.map((step) => step.roleKey)).toEqual([
      'management',
      person === 'founder' ? 'management' : 'founder',
    ]);
  },
);
it('rolls back the entire approval transaction after deadlock retries are exhausted inside the subject', async () => {
  const s = await sent(),
    session = await decide(s, 'accept_with_observations', [obs()]);
  const w = await request(s, [session.observations[0]!.id]);
  const bill = vi.spyOn(sales, 'markBillableFromDelivery');
  const closure = vi.spyOn(f.lifecycle, 'markClosureItemWaived').mockImplementation(async (tx) => {
    await tx.execute(
      sql`DO $$ BEGIN RAISE EXCEPTION 'injected deadlock' USING ERRCODE='40P01'; END $$`,
    );
    throw new Error('deadlock injection failed');
  });
  const [beforeWaiver] = await f.systemTx((tx) =>
    tx
      .select({ version: uatWaivers.version })
      .from(uatWaivers)
      .where(eq(uatWaivers.id, w.waiverId)),
  );
  const error = await act(w.approvalRequestId, 'approve').catch((e: unknown) => e);
  expect(dbBusyKindOf(error)).toBe('deadlock');
  expect(closure).toHaveBeenCalledTimes(ACT_TX_TRIES);
  expect(bill).toHaveBeenCalledTimes(ACT_TX_TRIES);
  expect((await f.approvals.get(w.approvalRequestId)).status).toBe('pending');
  const [afterWaiver] = await f.systemTx((tx) =>
    tx
      .select({ status: uatWaivers.status, version: uatWaivers.version })
      .from(uatWaivers)
      .where(eq(uatWaivers.id, w.waiverId)),
  );
  expect(afterWaiver).toMatchObject({ status: 'pending', version: beforeWaiver?.version });
  f.as('pmo');
  expect((await service.get(s.sessionId)).observations[0]?.status).toBe('open');
  expect(await milestone(s.milestoneId)).toMatchObject({ billingStatus: 'pending' });
});
it('bills acceptance with only a minor observation', async () => {
  const s = await sent(),
    bill = vi.spyOn(sales, 'markBillableFromDelivery');
  const session = await decide(s, 'accept_with_observations', [obs('minor')]);
  expect(session.status).toBe('accepted_with_observations');
  expect(bill).toHaveBeenCalledTimes(1);
  expect(await milestone(s.milestoneId)).toMatchObject({ billingStatus: 'billable' });
});
it('checks the portal customer, advances the session version and checks waiver membership across sessions', async () => {
  const s = await sent(false);
  const actor = { kind: 'user' as const, id: f.users.sales, correlationId: randomUUID() };
  const add = (customerPartyId: string) =>
    f.projectTx((tx) =>
      service.addUatObservation(tx, f.scope, actor, {
        sessionId: s.sessionId,
        customerPartyId,
        ...obs(),
      }),
    );
  await expect(add(randomUUID())).rejects.toMatchObject({ status: 404 });
  const observation = await add(s.customerPartyId);
  expect(observation.status).toBe('open');
  await expect(decide(s, 'reject', [obs()])).rejects.toMatchObject({ status: 409 });
  const start = vi.spyOn(f.lifecycle, 'transitionToUat');
  const second = await anotherSession(s);
  expect(start).not.toHaveBeenCalled();
  const accepted = await decide(second, 'accept_with_observations', [obs()]);
  await expect(request(second, [observation.id])).rejects.toMatchObject({
    status: 422,
    response: { code: 'invalid_waiver_observation' },
  });
  const waiver = await request(second, [accepted.observations[0]!.id]);
  const closure = vi.spyOn(f.lifecycle, 'markClosureItemWaived');
  await act(waiver.approvalRequestId, 'approve');
  expect(closure).not.toHaveBeenCalled();
});

async function anotherSession(s: Sent, milestoneId?: string) {
  const draft = await service.create({
    projectId: s.projectId,
    milestoneId,
    title: 'Follow-up',
    documentIds: [],
    testCases: [{ title: 'Follow-up test' }],
  });
  const session = await service.send(draft.id, draft.version);
  return {
    ...s,
    sessionId: session.id,
    expectedVersion: session.version,
    signedDocumentId: await signedDocument(session.id),
  };
}
function addCritical(s: Sent) {
  return f.projectTx((tx) =>
    service.addUatObservation(
      tx,
      f.scope,
      { kind: 'user', id: f.users.sales, correlationId: randomUUID() },
      { ...s, ...obs() },
    ),
  );
}
it.each(['fix', 'waive'] as const)(
  'releases deferred billing on another session after %s',
  async (action) => {
    const s = await sent(),
      other = await anotherSession(s);
    const observation = await addCritical(other);
    const bill = vi.spyOn(sales, 'markBillableFromDelivery');
    await decide(s, 'accept');
    expect(bill).not.toHaveBeenCalled();
    expect(await milestone(s.milestoneId)).toMatchObject({ billingStatus: 'pending' });
    if (action === 'fix') {
      const fixed = await service.resolveObservation(
        other.sessionId,
        observation.id,
        'fixed',
        other.expectedVersion + 1,
      );
      await service.resolveObservation(other.sessionId, observation.id, 'closed', fixed.version);
    } else {
      const w = await request(other, [observation.id]);
      f.as('management');
      const { version } = await f.approvals.get(w.approvalRequestId);
      const body = { action: 'approve' as const, expectedVersion: version },
        key = randomUUID();
      await f.approvals.act(w.approvalRequestId, body, key);
      await f.approvals.act(w.approvalRequestId, body, key);
    }
    expect(bill).toHaveBeenCalledTimes(1);
    expect(bill.mock.calls[0]?.[3].idempotencyKey).toContain(s.sessionId);
    expect(await milestone(s.milestoneId)).toMatchObject({ billingStatus: 'billable' });
  },
);
it('leaves a milestone with a delivery trigger pending on sign-off', async () => {
  const s = await sent(true, 'delivery');
  const bill = vi.spyOn(sales, 'markBillableFromDelivery');
  await decide(s, 'accept');
  expect(bill).not.toHaveBeenCalled();
  expect(await milestone(s.milestoneId)).toMatchObject({ billingStatus: 'pending' });
});
it('refuses staff package documents as a substitute for customer sign-off evidence', async () => {
  const s = await sent();
  const [staffDocumentId] = (await service.get(s.sessionId)).documentIds;
  await expect(
    decide({ ...s, signedDocumentId: staffDocumentId! }, 'accept'),
  ).rejects.toMatchObject({
    status: 422,
    response: { code: 'invalid_evidence_document' },
  });
  expect((await service.get(s.sessionId)).status).toBe('sent_to_customer');
});
it('requires signed evidence when critical observations defer billable acceptance', async () => {
  const s = await sent();
  await expect(
    decide({ ...s, signedDocumentId: null }, 'accept_with_observations', [obs()]),
  ).rejects.toMatchObject({ status: 422, response: { code: 'sign_off_evidence_required' } });
  expect(await service.get(s.sessionId)).toMatchObject({
    status: 'sent_to_customer',
    version: s.expectedVersion,
    observations: [],
  });
});
it.each([false, true])(
  'returns portal fields and respects customerVisible=%s in decision titles',
  async (customerVisible) => {
    const s = await sent(true, 'uat', customerVisible);
    const observation = await addCritical(s);
    expect(PortalUatSessionSchema.shape.observations.element.parse(observation)).toEqual(
      observation,
    );
    const decision = await decide(
      { ...s, expectedVersion: s.expectedVersion + 1 },
      'accept_with_observations',
      [obs('minor')],
    );
    expect(PortalUatSessionSchema.parse(decision)).toEqual(decision);
    expect(decision.milestoneTitle).toBe(customerVisible ? 'Delivery' : null);
    expect(decision.observations).toContainEqual(observation);
  },
);
async function addSecondBillingMilestone(a: Sent) {
  const salesOrderId = (await milestone(a.milestoneId))!.salesOrderId!;
  const milestoneId = randomUUID();
  await f.systemTx(async (tx) => {
    await tx
      .update(billingScheduleLines)
      .set({ trigger: 'uat' })
      .where(
        and(eq(billingScheduleLines.salesOrderId, salesOrderId), eq(billingScheduleLines.seq, 1)),
      );
    await tx.insert(projectMilestones).values({
      ...f.scope,
      id: milestoneId,
      projectId: a.projectId,
      seq: 2,
      title: 'Second milestone',
      salesOrderId,
      salesOrderScheduleLineSeq: 1,
      billingStatus: 'pending',
    });
  });
  return milestoneId;
}
it.each(['unsigned', 'signed'] as const)(
  'resolves the last observation without billing a later milestone for %s project acceptance',
  async (signature) => {
    const project = await sent(true, 'delivery');
    const session = await anotherSession(project);
    const decision = await decide(
      { ...session, signedDocumentId: signature === 'signed' ? session.signedDocumentId : null },
      'accept_with_observations',
      [obs()],
    );
    const later = await addSecondBillingMilestone(project);
    const bill = vi.spyOn(sales, 'markBillableFromDelivery');
    const resolved = await service.resolveObservation(
      session.sessionId,
      decision.observations[0]!.id,
      'fixed',
      (await service.get(session.sessionId)).version,
    );
    expect(resolved.observations[0]?.status).toBe('fixed');
    expect(bill).not.toHaveBeenCalled();
    expect(await milestone(later)).toMatchObject({ billingStatus: 'pending' });
  },
);
it('approves a waiver and bills the newer signed session after an unsigned project acceptance', async () => {
  const project = await sent(true, 'delivery');
  const observation = await addCritical(project);
  const older = await anotherSession(project);
  await decide({ ...older, signedDocumentId: null }, 'accept');
  const later = await addSecondBillingMilestone(project);
  const newer = await anotherSession(project, later);
  await decide(newer, 'accept');
  const waiver = await request(project, [observation.id]);
  const bill = vi.spyOn(sales, 'markBillableFromDelivery');
  await act(waiver.approvalRequestId, 'approve');
  expect(bill).toHaveBeenCalledTimes(1);
  expect(bill.mock.calls[0]?.[3]).toMatchObject({
    milestoneId: later,
    evidenceDocumentIds: [newer.signedDocumentId],
    idempotencyKey: `uat-sign-off:${newer.sessionId}:${later}`,
  });
  expect(await milestone(later)).toMatchObject({ billingStatus: 'billable' });
});
it('bills a second milestone by waiver and the first by its signed acceptance', async () => {
  const a = await sent();
  const milestoneId = await addSecondBillingMilestone(a);
  const b = await anotherSession(a, milestoneId);
  const decision = await decide(b, 'accept_with_observations', [obs()]);
  await decide(a, 'accept');
  const bill = vi.spyOn(sales, 'markBillableFromDelivery');
  const w = await request(b, [decision.observations[0]!.id]);
  await act(w.approvalRequestId, 'approve');
  expect(bill).toHaveBeenCalledTimes(2);
  expect(bill.mock.calls.map((call) => call[3])).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        milestoneId: a.milestoneId,
        trigger: 'uat_sign_off',
        waiverApprovalRequestId: null,
        evidenceDocumentIds: [a.signedDocumentId],
      }),
      expect.objectContaining({
        milestoneId,
        trigger: 'waiver_approved',
        waiverApprovalRequestId: w.approvalRequestId,
      }),
    ]),
  );
  for (const id of [a.milestoneId, milestoneId])
    expect(await milestone(id)).toMatchObject({ billingStatus: 'billable' });
});
it('keeps a milestone created after the sign-off out of deferred billing, even when its transaction began earlier', async () => {
  const s = await sent();
  const whole = await anotherSession(s);
  const blocker = await anotherSession(s);
  const observation = await addCritical(blocker);
  const salesOrderId = (await milestone(s.milestoneId))!.salesOrderId!;
  await f.systemTx((tx) =>
    tx
      .update(billingScheduleLines)
      .set({ trigger: 'uat' })
      .where(
        and(eq(billingScheduleLines.salesOrderId, salesOrderId), eq(billingScheduleLines.seq, 1)),
      ),
  );

  const c = await ownerPool.connect();
  let lateMilestoneId: string;
  try {
    await c.query('BEGIN');
    await c.query('SELECT now()');
    await c.query(
      `SELECT set_config('bos.tenant_id', $1, true),
              set_config('bos.organization_id', $2, true),
              set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'system:c30-cutoff-test', true),
              set_config('bos.correlation_id', $3, true),
              set_config('bos.ip', '', true),
              set_config('bos.user_agent', '', true)`,
      [f.scope.tenantId, f.scope.organizationId, `sys-${randomUUID()}`],
    );
    await decide(whole, 'accept');
    const inserted = await c.query<{ id: string }>(
      `INSERT INTO app.project_milestones
        (tenant_id, organization_id, project_id, seq, title, customer_visible, sales_order_id,
         sales_order_schedule_line_seq, billing_status)
       VALUES ($1, $2, $3, 2, 'Late milestone', false, $4, 1, 'pending') RETURNING id`,
      [f.scope.tenantId, f.scope.organizationId, s.projectId, salesOrderId],
    );
    lateMilestoneId = inserted.rows[0]!.id;
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }

  const waiver = await request(blocker, [observation.id]);
  await act(waiver.approvalRequestId, 'approve');
  expect(await milestone(s.milestoneId)).toMatchObject({ billingStatus: 'billable' });
  expect(await milestone(lateMilestoneId)).toMatchObject({ billingStatus: 'pending' });
});
it('bills a milestone committed while the sign-off waited for the project lock', async () => {
  const s = await sent();
  const whole = await anotherSession(s);
  const blocker = await anotherSession(s);
  const observation = await addCritical(blocker);
  const salesOrderId = (await milestone(s.milestoneId))!.salesOrderId!;
  await f.systemTx((tx) =>
    tx
      .update(billingScheduleLines)
      .set({ trigger: 'uat' })
      .where(
        and(eq(billingScheduleLines.salesOrderId, salesOrderId), eq(billingScheduleLines.seq, 1)),
      ),
  );

  const c = await ownerPool.connect();
  let lateMilestoneId: string;
  let deciding: ReturnType<typeof decide> | null = null;
  try {
    await c.query('BEGIN');
    await c.query('SELECT id FROM app.projects WHERE id = $1 FOR NO KEY UPDATE', [s.projectId]);
    await c.query(
      `SELECT set_config('bos.tenant_id', $1, true),
              set_config('bos.organization_id', $2, true),
              set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'system:c30-cutoff-test', true),
              set_config('bos.correlation_id', $3, true),
              set_config('bos.ip', '', true),
              set_config('bos.user_agent', '', true)`,
      [f.scope.tenantId, f.scope.organizationId, `sys-${randomUUID()}`],
    );

    deciding = decide(whole, 'accept');
    const deadline = Date.now() + 5000;
    let waiting = 0;
    while (waiting === 0 && Date.now() < deadline) {
      const result = await ownerPool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted',
      );
      waiting = result.rows[0]?.n ?? 0;
      if (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(waiting).toBeGreaterThan(0);

    const inserted = await c.query<{ id: string }>(
      `INSERT INTO app.project_milestones
        (tenant_id, organization_id, project_id, seq, title, customer_visible, sales_order_id,
         sales_order_schedule_line_seq, billing_status)
       VALUES ($1, $2, $3, 2, 'Late milestone', false, $4, 1, 'pending') RETURNING id`,
      [f.scope.tenantId, f.scope.organizationId, s.projectId, salesOrderId],
    );
    lateMilestoneId = inserted.rows[0]!.id;
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }

  if (deciding === null) throw new Error('UAT sign-off did not start');
  await deciding;
  const waiver = await request(blocker, [observation.id]);
  await act(waiver.approvalRequestId, 'approve');
  expect(await milestone(lateMilestoneId)).toMatchObject({ billingStatus: 'billable' });
});
it('waives an observation before acceptance without closing UAT or billing', async () => {
  const s = await sent(),
    observation = await addCritical(s);
  const bill = vi.spyOn(sales, 'markBillableFromDelivery'),
    closure = vi.spyOn(f.lifecycle, 'markClosureItemWaived');
  const w = await request(s, [observation.id]);
  await act(w.approvalRequestId, 'approve');
  f.as('pmo');
  expect(await service.get(s.sessionId)).toMatchObject({
    status: 'sent_to_customer',
    observations: [{ status: 'waived' }],
  });
  expect(closure).not.toHaveBeenCalled();
  expect(bill).not.toHaveBeenCalled();
});
it('sends a bell notification only to active portal users of the project customer', async () => {
  const s = await sent(false);
  const portalUser = async (partyId: string) => {
    const { rows } = await ownerPool.query<{ id: string }>(
      'SELECT id FROM app.idp_orgs WHERE party_id=$1',
      [partyId],
    );
    return (await createPortalUser(ownerPool, { ...f.scope, idpOrgId: rows[0]!.id })).userId;
  };
  const first = await portalUser(s.customerPartyId),
    second = await portalUser(s.customerPartyId);
  const inactive = await portalUser(s.customerPartyId);
  await f.systemTx((tx) =>
    tx.update(users).set({ status: 'inactive' }).where(eq(users.id, inactive)),
  );
  await portalUser(await f.seedCustomer());
  const next = await anotherSession(s);
  const project = await f.readProject(s.projectId);
  const { rows } = await ownerPool.query(
    'SELECT user_id, title, body, link, dedupe_key FROM app.notifications WHERE dedupe_key LIKE $1 ORDER BY user_id',
    [`uat.sent:${next.sessionId}:%`],
  );
  expect(rows).toEqual(
    [first, second].sort().map((userId) => ({
      user_id: userId,
      title: `${project.code}: UAT ready for review`,
      body: 'Acceptance testing package "Follow-up" is ready for your review.',
      link: `/projects/${s.projectId}`,
      dedupe_key: `uat.sent:${next.sessionId}:${userId}`,
    })),
  );
});
it('serializes document removal behind uncommitted sign-off and preserves the signed package', async () => {
  const s = await sent(false);
  const { documentId } = await seedPmDocument(f.db, f.scope, {
    ownerType: 'uat_package',
    ownerId: s.sessionId,
  });
  let removal: Promise<unknown> | undefined;
  await f.projectTx(async (tx) => {
    await service.recordCustomerUatDecision(
      tx,
      f.scope,
      { kind: 'user', id: f.users.sales, correlationId: randomUUID() },
      { ...s, signedDocumentId: documentId, decision: 'accept', observations: [] },
    );
    removal = f
      .projectTx((other) => documents.removeInTransaction(other, f.scope, documentId))
      .catch((error: unknown) => error);
    await vi.waitFor(
      async () => {
        // PostgreSQL caches activity snapshots for the lifetime of this transaction.
        await tx.execute(sql`SELECT pg_stat_clear_snapshot()`);
        const waiting = await tx.execute<{ blocked: boolean }>(sql`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity a WHERE pg_backend_pid() = ANY(pg_blocking_pids(a.pid))
          AND a.query ILIKE '%uat_sessions%' AND a.query ILIKE '%for share%'
      ) AS blocked`);
        expect(waiting.rows[0]?.blocked).toBe(true);
      },
      { timeout: 5000 },
    );
  });
  expect(await removal).toMatchObject({
    status: 409,
    response: { message: 'This record no longer accepts attachments' },
  });
  const { rows } = await ownerPool.query('SELECT removed_at FROM app.documents WHERE id=$1', [
    documentId,
  ]);
  expect(rows).toEqual([{ removed_at: null }]);
});
