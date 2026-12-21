// Exercise the mounted portal module against migrated Postgres. Substitute the request identity and
// external transports, keeping the permission decision, queries, domain services and transactions real.
import 'reflect-metadata';
import { z } from 'zod';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { AuthzService } from '../../platform/authz/authz.service';
import { DocumentsModule } from '../../platform/documents/documents.module';
import { DiskStorageAdapter } from '../../platform/documents/storage.adapter';
import { SettingsService } from '../../platform/settings/settings.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { SalesOrdersModule } from '../sales-orders/sales-orders.module';
import { LedgerService } from '../ledger/ledger.service';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PortalChangeRequestSchema,
  PortalProjectMilestoneSchema,
  PortalProjectSummarySchema,
  PortalSharedDocumentSchema,
  PortalUatSessionSchema,
  type Permission,
  type AccessScope,
} from '@bos/contracts';
import {
  createPortalUser,
  documents,
  documentVersions,
  projectChangeRequests,
  uatSessions,
  projectMilestones,
  users,
  employeeCostRates,
  projectTeamMembers,
  pmStates,
  pmWorkItems,
  pmWorkItemAssignees,
  pmWorkItemComments,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Module, type INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, it, expect, vi } from 'vitest';
import { configureApp } from '../../app.setup';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { can } from '../../platform/authz/can';
import { CAN_KEY } from '../../platform/authz/decorators';
import { AuditModule } from '../../platform/audit/audit.module';
import { AuditService } from '../../platform/audit/audit.service';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { DB } from '../../platform/db/db.module';
import { SignedLinks } from '../../platform/documents/signed-link';
import { DocumentsService } from '../../platform/documents/documents.service';
import { ProjectsCaller } from '../projects/projects.caller';
import { createProjectsFixture, type ProjectsFixture } from '../projects/test/projects.fixture';
import { ChangeRequestsModule } from '../change-requests/change-requests.module';
import { ChangeRequestsService } from '../change-requests/change-requests.service';
import {
  DELIVERY_BILLING_PORT,
  type DeliveryBillingPort,
} from '../pm/milestones/delivery-billing.port';
import { PmMilestonesModule } from '../pm/milestones/pm-milestones.module';
import {
  seedPmDocument,
  addPmDocumentVersion,
  removePmDocument,
} from '../pm/milestones/testing/pm-documents.seed';
import { UatModule } from '../uat/uat.module';
import { UatService } from '../uat/uat.service';
import { PortalProjectsModule } from './portal-projects.module';

let database: TestDatabase, owner: Pool, pool: Pool, f: ProjectsFixture, app: INestApplication;
let storageRoot: string, orderId: string;
let staff = false;
let projectId: string,
  party: string,
  foreign: string,
  draft: string,
  cancelled: string,
  customerUserId: string,
  customerOrgId: string,
  file: string,
  internalApproval: string;
const mid = randomUUID(),
  sid = randomUUID(),
  draftSession = randomUUID(),
  crId = randomUUID();
let role: 'customer_admin' | 'customer_user' = 'customer_admin';
/** A custom customer role's grants; unset, the caller holds `role`'s defaults. */
let customGrants: Map<Permission, AccessScope> | undefined;
function identity() {
  const base = f.caller.current();
  if (staff) return base;
  return {
    ...base,
    principal: {
      ...base.principal,
      userId: customerUserId,
      idpOrgId: customerOrgId,
      orgKind: 'customer' as const,
      partyId: party,
      roles: [role],
      grants:
        customGrants ??
        (new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, AccessScope>),
    },
    actor: { kind: 'user' as const, id: customerUserId, correlationId: 'portal-test' },
  };
}
@Module({})
class EmptyDependencies {}
beforeAll(async () => {
  database = await createTestDatabase();
  owner = new Pool({ connectionString: database.ownerUrl });
  pool = new Pool({ connectionString: database.appNoRlsUrl });
  f = await createProjectsFixture({ db: drizzle({ client: pool }), ownerPool: owner });
  const order = await f.seedConfirmedSalesOrder();
  orderId = order.salesOrderId;
  const project = await f.seedProject('active', {
    salesOrderId: orderId,
    customerPartyId: order.customerPartyId,
  });
  projectId = project.projectId;
  party = project.customerPartyId;
  const org = await owner.query<{ id: string }>('select id from app.idp_orgs where party_id=$1', [
    party,
  ]);
  customerOrgId = org.rows[0]!.id;
  customerUserId = (await createPortalUser(owner, { ...f.scope, idpOrgId: customerOrgId })).userId;
  foreign = (await f.seedProject('planned')).projectId;
  draft = (await f.seedProject('draft', { customerPartyId: party })).projectId;
  cancelled = (await f.seedProject('cancelled', { customerPartyId: party })).projectId;
  internalApproval = await f.insertApprovalRequest({
    documentType: 'change_request',
    documentId: crId,
    status: 'approved',
  });
  file = (
    await seedPmDocument(f.db, f.scope, {
      ownerType: 'project_shared_document',
      ownerId: projectId,
    })
  ).documentId;
  await f.systemTx(async (tx) => {
    const scoped = { ...f.scope, projectId };
    await tx.update(documents).set({ createdBy: customerUserId }).where(eq(documents.id, file));
    await tx.insert(projectMilestones).values([
      {
        ...scoped,
        id: mid,
        seq: 1,
        title: 'Delivery',
        customerVisible: true,
        status: 'delivered',
        salesOrderId: orderId,
        salesOrderScheduleLineSeq: 2,
        billingStatus: 'pending',
      },
      { ...scoped, seq: 2, title: 'Private milestone' },
    ]);
    await tx.insert(uatSessions).values([
      {
        ...scoped,
        id: sid,
        title: 'Customer review',
        status: 'sent_to_customer',
        sentAt: new Date(),
        sentBy: f.users.pm,
      },
      { ...scoped, id: draftSession, title: 'Private draft' },
    ]);
    await tx.insert(projectChangeRequests).values({
      ...scoped,
      id: crId,
      number: 'CR-PRIVATE',
      requestedBy: f.users.pm,
      title: 'Change',
      description: 'Extra service',
      reason: 'Customer request',
      origin: 'staff',
      status: 'pending_customer_approval',
      pricing: 'priced',
      fxRate: '1',
      currency: 'NPR',
      amount: '120.00',
      nprEquivalent: '120.00',
      internalCostImpactNpr: '9173.21',
      marginImpactPct: '13.8471',
      effortHours: '872.42',
      scopeImpact: 'Private assessment',
      approvalRequestId: internalApproval,
    });
    await tx
      .update(users)
      .set({ displayName: 'Private Assignee' })
      .where(eq(users.id, f.users.pmo));
    await tx.insert(employeeCostRates).values({
      ...f.scope,
      userId: f.users.pmo,
      effectiveFrom: '2026-01-01',
      hourlyRate: '7891.78',
    });
    await tx
      .insert(projectTeamMembers)
      .values({ ...scoped, userId: f.users.pmo, projectRole: 'Engineer' });
    const stateId = randomUUID(),
      workItemId = randomUUID();
    await tx
      .insert(pmStates)
      .values({ ...scoped, id: stateId, group: 'started', name: 'Building', color: '#112233' });
    await tx
      .insert(pmWorkItems)
      .values({ ...scoped, id: workItemId, stateId, sequenceId: 1, name: 'Private work item' });
    await tx.insert(pmWorkItemAssignees).values({ ...scoped, workItemId, userId: f.users.pmo });
    await tx.insert(pmWorkItemComments).values({
      ...scoped,
      workItemId,
      authorUserId: f.users.pmo,
      commentHtml: 'Private engineering note',
      commentStripped: 'Private engineering note',
    });
  });
  const notice = f.notify as unknown as NotifyService;
  const changes = new ChangeRequestsService(
    f.db,
    f.audit,
    f.caller,
    f.numbering,
    f.approvals,
    notice,
    f.lifecycle,
    {} as never,
  );
  const sales = new SalesOrdersService(
    f.db,
    new SettingsService(f.db),
    f.numbering,
    f.audit,
    new LedgerService(),
    f.caller,
  );
  const acceptance = new UatService(f.db, f.caller, f.lifecycle, sales, f.approvals);
  storageRoot = await mkdtemp(join(tmpdir(), 'portal-project-'));
  const docs = new DocumentsService(
    f.db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(randomUUID(), { claim: () => Promise.resolve(true) }),
    { add: vi.fn().mockResolvedValue({}) } as never,
    new AuthzService(f.db, {} as never),
    f.audit,
  );
  new UatModule(f.db, docs, f.approvals, f.lifecycle, sales, f.audit).onModuleInit();
  new ChangeRequestsModule(f.db, docs, f.approvals, f.audit, notice).onModuleInit();
  const deps = new Map<unknown, unknown>([
    [DB, f.db],
    [DocumentsService, docs],
    [AuditService, f.audit],
    [NotifyService, new NotifyService(f.db, {} as never, {} as never, {} as never)],
    [ChangeRequestsService, changes],
    [UatService, acceptance],
    [SalesOrdersService, sales],
  ]);
  const builder = Test.createTestingModule({ imports: [PortalProjectsModule] });
  for (const mod of [
    DocumentsModule,
    AuditModule,
    NotifyModule,
    ChangeRequestsModule,
    UatModule,
    SalesOrdersModule,
  ])
    builder.overrideModule(mod).useModule(EmptyDependencies);
  const nest = await builder
    .overrideProvider(ProjectsCaller)
    .useValue({ current: identity })
    .useMocker((token) => deps.get(token))
    .compile();
  app = nest.createNestApplication();
  app.use((_req: Request, _res: Response, next: NextFunction) =>
    runWithRequestStore('portal-test', () => {
      const p = identity().principal;
      bindIdentity({
        ...f.scope,
        orgKind: p.orgKind,
        partyId: p.partyId,
        idpOrgId: p.idpOrgId,
        userId: p.zitadelUserId,
        roles: [...p.roles],
        departmentId: p.departmentId,
        tokenExp: Date.now() / 1000 + 60,
      });
      bindPrincipal(p);
      next();
    }),
  );
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  const reflector = app.get(Reflector);
  app.useGlobalGuards({
    canActivate: (ctx) =>
      can(identity().principal, reflector.get<Permission>(CAN_KEY, ctx.getHandler())).allowed,
  });
  await app.init();
}, 120000);
afterAll(async () => {
  await app?.close();
  await Promise.all([owner?.end(), pool?.end()]);
  await database?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});
function http(id: string, path = '', body?: object, key = randomUUID()) {
  const client = request(app.getHttpServer() as Server),
    url = '/v1/portal/projects' + (id ? '/' + id : '') + path;
  return (body ? client.post(url).set('Idempotency-Key', key).send(body) : client.get(url)).set(
    'x-request-id',
    'portal-project-test',
  );
}
it('returns the same refusal across every project route for foreign, hidden and unknown projects', async () => {
  const routes: [string, object?][] = [
    [''],
    ['/milestones'],
    ['/comments'],
    ['/documents'],
    ['/documents/' + file + '/link'],
    ['/change-requests'],
    ['/change-requests/' + crId],
    ['/uat'],
    ['/uat/' + sid],
    ['/comments', { body: 'Hello' }],
    ['/documents', { documentId: file, kind: 'other' }],
    ['/change-requests', { title: 'New', description: 'More', reason: 'Need' }],
    ['/milestones/' + mid + '/sign-off', { signoffDocumentId: file }],
    ['/change-requests/' + crId + '/decision', { expectedVersion: 1, decision: 'approve' }],
    ['/uat/' + sid + '/observations', { description: 'Review', severity: 'minor' }],
    ['/uat/' + sid + '/sign-off', { expectedVersion: 1, decision: 'accept' }],
  ];
  const reference = (await http(randomUUID()).expect(404)).text;
  for (const id of [foreign, draft, cancelled, randomUUID()])
    for (const [path, body] of routes)
      expect((await http(id, path, body).expect(404)).text).toBe(reference);
});
it('keeps child ids bound to the requested project even within one customer party', async () => {
  const sibling = (await f.seedProject('planned', { customerPartyId: party })).projectId;
  const hidden = (await http(randomUUID()).expect(404)).text;
  for (const [path, body] of [
    ['/milestones/' + mid + '/sign-off', { signoffDocumentId: file }],
    ['/change-requests/' + crId],
    ['/change-requests/' + crId + '/decision', { expectedVersion: 1, decision: 'approve' }],
    ['/uat/' + sid],
    ['/uat/' + sid + '/sign-off', { expectedVersion: 1, decision: 'accept' }],
    ['/documents', { documentId: file, kind: 'other' }],
  ] as [string, object?][])
    expect((await http(sibling, path, body).expect(404)).text).toBe(hidden);
});
it('shows only customer fields across the portal reads', async () => {
  const list = await http('').expect(200);
  const ids = PortalProjectSummarySchema.array()
    .parse(list.body)
    .map((project) => project.id);
  expect(ids).toContain(projectId);
  for (const id of [draft, cancelled, foreign]) expect(ids).not.toContain(id);
  for (const path of [
    '',
    '/milestones',
    '/comments',
    '/documents',
    '/change-requests',
    '/change-requests/' + crId,
    '/uat',
    '/uat/' + sid,
  ]) {
    const result = await http(projectId, path).expect(200);
    for (const forbidden of [
      'contractValue',
      'budget',
      'hourlyRate',
      'internalCostImpact',
      'marginImpact',
      'effortHours',
      'scopeImpact',
      'approvalRequestId',
      internalApproval,
      '9173.21',
      '13.8471',
      '872.42',
      '7891.78',
      'Private assessment',
      'Private Assignee',
      'Private work item',
      'Private engineering note',
      'Private milestone',
      'Private draft',
    ])
      expect(list.text + result.text).not.toContain(forbidden);
  }
  await http(projectId, '/uat/' + draftSession).expect(404);
});
it('publishes a customer comment and replays the creation exactly once', async () => {
  const body = { body: 'Delivery looks good' },
    key = randomUUID();
  const created = await http(projectId, '/comments', body, key).expect(201);
  expect(created.body).toMatchObject({ authorKind: 'customer', body: body.body });
  expect((await http(projectId, '/comments', body, key)).body).toEqual(created.body);
  expect((await http(projectId, '/comments')).body).toEqual([created.body]);
});
async function assertInformed(id: string, action: string) {
  expect(
    (
      await owner.query('select id from app.notifications where user_id=$1 and dedupe_key=$2', [
        f.users.pm,
        action + ':' + id,
      ])
    ).rows,
  ).toHaveLength(1);
  expect(
    (
      await owner.query('select id from audit.audit_events where entity_id=$1 and action=$2', [
        id,
        action,
      ])
    ).rows,
  ).toHaveLength(1);
}
it('uploads bytes through the portal for each supported owner', async () => {
  const bytes = Buffer.from('%PDF-1.4\nportal file\n%%EOF');
  const meta = {
    filename: 'delivery.pdf',
    declaredMime: 'application/pdf',
    sizeBytes: bytes.length,
  };
  for (const [type, id] of [
    ['project_shared_document', projectId],
    ['uat_package', sid],
    ['change_request', crId],
  ]) {
    const path = '/files/' + type + '/' + id;
    await http(foreign, path, meta).expect(404);
    const created = await http(projectId, path, meta).expect(201);
    const { uploadPath } = z.object({ uploadPath: z.string() }).parse(created.body);
    const put = (url: string) =>
      request(app.getHttpServer() as Server)
        .put(url)
        .set('Content-Type', 'application/pdf')
        .send(bytes);
    await put(uploadPath.replace('/projects/' + projectId, '/projects/' + foreign)).expect(404);
    f.as('founder');
    staff = true;
    try {
      await http(projectId, path, meta).expect(403);
      await put(uploadPath).expect(403);
    } finally {
      staff = false;
      f.as('pm');
    }
    expect((await put(uploadPath).expect(200)).body).toMatchObject({ status: 'quarantined' });
  }
});
it("reports the scan state of the customer's own upload and hides every other document", async () => {
  const seed = async (ownerType: string, ownerId: string, createdBy: string) => {
    const doc = await seedPmDocument(f.db, f.scope, { ownerType, ownerId }, 'quarantined');
    await f.systemTx((tx) =>
      tx.update(documents).set({ createdBy }).where(eq(documents.id, doc.documentId)),
    );
    return doc;
  };
  const own = await seed('project_shared_document', projectId, customerUserId);
  expect((await http(projectId, '/files/' + own.documentId).expect(200)).body).toEqual({
    documentId: own.documentId,
    versionId: own.versionId,
    status: 'quarantined',
    scannedAt: null,
  });
  const scanned = await addPmDocumentVersion(f.db, f.scope, own.documentId, 'clean');
  const clean: unknown = (await http(projectId, '/files/' + own.documentId).expect(200)).body;
  expect(clean).toMatchObject({ documentId: own.documentId, versionId: scanned, status: 'clean' });
  z.object({ scannedAt: z.string().min(1) }).parse(clean);
  for (const [type, id] of [
    ['change_request', crId],
    ['uat_package', sid],
  ]) {
    const doc = await seed(type!, id!, customerUserId);
    expect((await http(projectId, '/files/' + doc.documentId).expect(200)).body).toMatchObject({
      status: 'quarantined',
    });
  }

  const otherParty = await f.seedProject('planned');
  const otherOrg = await owner.query<{ id: string }>(
    'select id from app.idp_orgs where party_id=$1',
    [otherParty.customerPartyId],
  );
  const otherCustomer = (
    await createPortalUser(owner, { ...f.scope, idpOrgId: otherOrg.rows[0]!.id })
  ).userId;
  const sibling = (await f.seedProject('planned', { customerPartyId: party })).projectId;
  const removed = await seed('project_shared_document', projectId, customerUserId);
  await removePmDocument(f.db, f.scope, removed.documentId);
  const hidden = (await http(randomUUID()).expect(404)).text;
  for (const doc of [
    await seed('project_shared_document', projectId, f.users.pm),
    await seed('project_shared_document', projectId, otherCustomer),
    await seed('project_shared_document', sibling, customerUserId),
    await seed('uat_package', draftSession, customerUserId),
    removed,
    { documentId: randomUUID() },
  ])
    expect((await http(projectId, '/files/' + doc.documentId).expect(404)).text).toBe(hidden);
  expect((await http(foreign, '/files/' + own.documentId).expect(404)).text).toBe(hidden);
  expect((await http(sibling, '/files/' + own.documentId).expect(404)).text).toBe(hidden);
});
it('hides staff evidence and unknown evidence across all customer actions', async () => {
  const staffFile = (
    await seedPmDocument(f.db, f.scope, {
      ownerType: 'project_shared_document',
      ownerId: projectId,
    })
  ).documentId;
  await f.systemTx((tx) =>
    tx.update(documents).set({ createdBy: f.users.pm }).where(eq(documents.id, staffFile)),
  );
  const hidden = (await http(randomUUID()).expect(404)).text;
  for (const documentId of [staffFile, randomUUID()]) {
    const obs = { description: 'Should not persist', severity: 'minor', documentIds: [documentId] };
    for (const [path, body] of [
      [
        '/change-requests',
        { title: 'Request', description: 'Request', reason: 'Needed', documentIds: [documentId] },
      ],
      [
        '/change-requests/' + crId + '/decision',
        { decision: 'approve', expectedVersion: 1, signedAddendumDocumentId: documentId },
      ],
      ['/milestones/' + mid + '/sign-off', { signoffDocumentId: documentId }],
      ['/uat/' + sid + '/observations', obs],
      [
        '/uat/' + sid + '/sign-off',
        { decision: 'accept', expectedVersion: 1, signedDocumentId: documentId },
      ],
      [
        '/uat/' + sid + '/sign-off',
        { decision: 'accept_with_observations', expectedVersion: 1, observations: [obs] },
      ],
    ] as [string, object][])
      expect((await http(projectId, path, body).expect(404)).text).toBe(hidden);
  }
  expect((await http(projectId, '/uat/' + sid)).body).toMatchObject({
    observations: [],
    version: 1,
  });
});
it('hides the PM evidence refusal when the latest file version is unavailable', async () => {
  const bad = (
    await seedPmDocument(
      f.db,
      f.scope,
      { ownerType: 'project_shared_document', ownerId: projectId },
      'infected',
    )
  ).documentId;
  await f.systemTx((tx) =>
    tx.update(documents).set({ createdBy: customerUserId }).where(eq(documents.id, bad)),
  );
  const hidden = await http(randomUUID()).expect(404);
  expect(
    (
      await http(projectId, '/milestones/' + mid + '/sign-off', { signoffDocumentId: bad }).expect(
        404,
      )
    ).text,
  ).toBe(hidden.text);
});
it('allows a regular customer to add an observation once', async () => {
  const id = randomUUID(),
    body = { description: 'Colour mismatch', severity: 'minor' },
    key = randomUUID();
  await f.systemTx((tx) =>
    tx.insert(uatSessions).values({
      ...f.scope,
      projectId,
      id,
      title: 'Check',
      status: 'sent_to_customer',
      sentAt: new Date(),
      sentBy: f.users.pm,
    }),
  );
  await http(projectId, '/uat/' + id + '/sign-off', {
    decision: 'accept_with_observations',
    expectedVersion: 1,
  }).expect(422);
  // A rejection, too, rests on an observation: a comment alone does not reject a session that has none.
  const bare = await http(projectId, '/uat/' + id + '/sign-off', {
    decision: 'reject',
    expectedVersion: 1,
    comment: 'Not ready',
  }).expect(422);
  expect(JSON.stringify(bare.body)).toContain('Add an observation before rejecting');
  role = 'customer_user';
  try {
    const path = '/uat/' + id + '/observations',
      created = await http(projectId, path, body, key).expect(201);
    expect((await http(projectId, path, body, key)).body).toEqual(created.body);
    await assertInformed(z.object({ id: z.guid() }).parse(created.body).id, 'portal.uat.observed');
    expect((await http(projectId, '/uat/' + id)).body).toMatchObject({
      version: 2,
      observations: [created.body],
    });
  } finally {
    role = 'customer_admin';
  }
  // A plain accept still refuses while an observation is open.
  const open = await http(projectId, '/uat/' + id + '/sign-off', {
    expectedVersion: 2,
    decision: 'accept',
  }).expect(422);
  expect(JSON.stringify(open.body)).toContain('Resolve outstanding observations');
  const signed = await http(projectId, '/uat/' + id + '/sign-off', {
    expectedVersion: 2,
    decision: 'accept_with_observations',
  }).expect(201);
  expect(signed.body).toMatchObject({ status: 'accepted_with_observations' });
  await assertInformed(id, 'portal.uat.signed');
});
it('refuses a UAT observation from a read-only customer role, writing nothing', async () => {
  const id = randomUUID();
  await f.systemTx((tx) =>
    tx.insert(uatSessions).values({
      ...f.scope,
      projectId,
      id,
      title: 'Read-only check',
      status: 'sent_to_customer',
      sentAt: new Date(),
      sentBy: f.users.pm,
    }),
  );
  customGrants = new Map([['portal.project.read', 'customer_org']]);
  try {
    await http(projectId, '/uat/' + id).expect(200);
    await http(projectId, '/uat/' + id + '/observations', {
      description: 'Looks off',
      severity: 'minor',
    }).expect(403);
  } finally {
    customGrants = undefined;
  }
  const rows = await owner.query('SELECT id FROM app.uat_observations WHERE uat_session_id=$1', [
    id,
  ]);
  expect(rows.rows).toEqual([]);
});
it('refuses a UAT observation from a customer role that may comment but not read the project', async () => {
  const id = randomUUID();
  await f.systemTx((tx) =>
    tx.insert(uatSessions).values({
      ...f.scope,
      projectId,
      id,
      title: 'Comment-only check',
      status: 'sent_to_customer',
      sentAt: new Date(),
      sentBy: f.users.pm,
    }),
  );
  customGrants = new Map([['portal.project.comment', 'customer_org']]);
  try {
    await http(projectId, '/uat/' + id + '/observations', {
      description: 'Looks off',
      severity: 'minor',
    }).expect(403);
  } finally {
    customGrants = undefined;
  }
  const rows = await owner.query('SELECT id FROM app.uat_observations WHERE uat_session_id=$1', [
    id,
  ]);
  expect(rows.rows).toEqual([]);
});
it('submits and decides through the CR domain and enforces both sign-off permissions', async () => {
  const created = await http(projectId, '/change-requests', {
    title: 'Requested change',
    description: 'Extra service',
    reason: 'Needed',
  }).expect(201);
  expect(PortalChangeRequestSchema.parse(created.body)).toMatchObject({
    version: 1,
    status: 'submitted',
  });
  const path = '/change-requests/' + crId + '/decision',
    uat = '/uat/' + sid + '/sign-off';
  role = 'customer_user';
  try {
    await http(projectId, path, { expectedVersion: 1, decision: 'approve' }).expect(403);
    await http(projectId, uat, { expectedVersion: 1, decision: 'accept' }).expect(403);
  } finally {
    role = 'customer_admin';
  }
  const decided = await http(projectId, path, { expectedVersion: 1, decision: 'approve' }).expect(
    201,
  );
  expect(PortalChangeRequestSchema.parse(decided.body)).toMatchObject({
    version: 2,
    status: 'approved',
  });
  expect((await http(projectId, '/change-requests/' + crId)).body).toEqual(decided.body);
  const signed = await http(projectId, uat, { expectedVersion: 1, decision: 'accept' }).expect(201);
  expect(PortalUatSessionSchema.parse(signed.body)).toMatchObject({
    version: 2,
    status: 'accepted',
  });
  expect((await http(projectId, '/uat/' + sid)).body).toEqual(signed.body);
});
it('signs a visible milestone with an uploaded file and counts only visible milestones', async () => {
  const milestones = app.select(PmMilestonesModule);
  const port = milestones.get<DeliveryBillingPort>(DELIVERY_BILLING_PORT, { strict: true });
  const bill = vi.spyOn(port, 'markBillableFromDelivery');
  const result = await http(projectId, '/milestones/' + mid + '/sign-off', {
    signoffDocumentId: file,
  }).expect(201);
  expect(PortalProjectMilestoneSchema.parse(result.body).status).toBe('accepted');
  const project = PortalProjectSummarySchema.parse((await http(projectId).expect(200)).body);
  expect(project.progressPct).toBe(100);
  await assertInformed(mid, 'portal.milestone.signed');
  expect(bill).toHaveBeenCalledOnce();
  const line = await owner.query(
    'select status,billable_evidence_document_id from app.billing_schedule_lines where sales_order_id=$1 and seq=2',
    [orderId],
  );
  expect(line.rows).toEqual([{ status: 'billable', billable_evidence_document_id: file }]);
});
it('shares once, audits and notifies the PM, and refuses an unusable download', async () => {
  const path = '/documents/' + file + '/link',
    body = { documentId: file, kind: 'other' },
    key = randomUUID();
  const hidden = (await http(projectId, path).expect(404)).text;
  const response = await http(projectId, '/documents', body, key).expect(201);
  const share = PortalSharedDocumentSchema.parse(response.body);
  expect((await http(projectId, '/documents', body, key)).body).toEqual(share);
  await http(projectId, '/documents', body).expect(409);
  await assertInformed(share.id, 'portal.document.shared');
  await http(projectId, path).expect(200);
  expect((await http(projectId, '/documents')).body).toEqual([share]);
  for (const status of ['quarantined', 'infected'] as const) {
    await addPmDocumentVersion(f.db, f.scope, file, status);
    expect((await http(projectId, '/documents').expect(200)).body).toEqual([]);
    expect((await http(projectId, path).expect(404)).text).toBe(hidden);
  }
  await removePmDocument(f.db, f.scope, file);
  expect((await http(projectId, '/documents')).body).toEqual([]);
  expect((await http(projectId, path).expect(404)).text).toBe(hidden);
});

it('replays comments, shares, milestone acceptance, change requests and observations after completion', async () => {
  const { projectId: id } = await f.seedProject('active', { customerPartyId: party });
  const { documentId } = await seedPmDocument(f.db, f.scope, {
    ownerType: 'project_shared_document',
    ownerId: id,
  });
  const milestone = randomUUID();
  await f.systemTx(async (tx) => {
    await tx
      .update(documents)
      .set({ createdBy: customerUserId })
      .where(eq(documents.id, documentId));
    await tx.insert(projectMilestones).values({
      ...f.scope,
      projectId: id,
      id: milestone,
      seq: 1,
      title: 'Delivery',
      customerVisible: true,
      status: 'delivered',
    });
  });
  const sessionId = randomUUID();
  await f.systemTx((tx) =>
    tx.insert(uatSessions).values({
      ...f.scope,
      projectId: id,
      id: sessionId,
      title: 'Customer review',
      status: 'sent_to_customer',
      sentAt: new Date(),
      sentBy: f.users.pm,
    }),
  );
  const changeKey = randomUUID(),
    observationKey = randomUUID();
  const change = () =>
    http(
      id,
      '/change-requests',
      { title: 'Extra work', description: 'More', reason: 'Needed' },
      changeKey,
    );
  const observe = () =>
    http(
      id,
      '/uat/' + sessionId + '/observations',
      { description: 'Review', severity: 'minor' },
      observationKey,
    );
  const firstChange = await change().expect(201),
    firstObservation = await observe().expect(201);
  const commentKey = randomUUID(),
    shareKey = randomUUID();
  const comment = () => http(id, '/comments', { body: 'Received' }, commentKey);
  const share = () => http(id, '/documents', { documentId, kind: 'other' }, shareKey);
  const sign = () =>
    http(id, '/milestones/' + milestone + '/sign-off', { signoffDocumentId: documentId });
  const firstComment = await comment().expect(201),
    firstShare = await share().expect(201),
    firstSign = await sign().expect(201);
  f.as('pm');
  const version = async () => (await f.readProject(id)).version;
  await f.lifecycle.moveToUat(id, { expectedVersion: await version() });
  for (const item of [
    'deliverables_accepted',
    'uat_signed_off',
    'billing_complete',
    'support_handover',
    'profitability_reviewed',
  ] as const)
    await f.lifecycle.completeClosureItem(id, { expectedVersion: await version(), item });
  await f.lifecycle.complete(id, { expectedVersion: await version() });
  const completed = await f.readProject(id);
  expect(completed.status).toBe('completed');
  expect((await change().expect(firstChange.status)).body).toEqual(firstChange.body);
  expect((await observe().expect(firstObservation.status)).body).toEqual(firstObservation.body);
  const changes = await owner.query(
    'SELECT id, version FROM app.project_change_requests WHERE project_id=$1',
    [id],
  );
  const observations = await owner.query(
    'SELECT id FROM app.uat_observations WHERE uat_session_id=$1',
    [sessionId],
  );
  const session = await owner.query('SELECT version FROM app.uat_sessions WHERE id=$1', [
    sessionId,
  ]);
  expect(changes.rows).toEqual([
    { id: PortalChangeRequestSchema.parse(firstChange.body).id, version: 1 },
  ]);
  expect(observations.rows).toEqual([
    { id: z.object({ id: z.guid() }).parse(firstObservation.body).id },
  ]);
  expect(session.rows).toEqual([{ version: 2 }]);
  expect(await version()).toBe(completed.version);
  expect((await comment().expect(201)).body).toEqual(firstComment.body);
  expect((await share().expect(201)).body).toEqual(firstShare.body);
  expect((await sign().expect(201)).body).toEqual(firstSign.body);
  await assertInformed(milestone, 'portal.milestone.signed');
  await http(id, '/comments', { body: 'Late' }).expect(422);
});

it('lists only the live clean package files of each UAT session and serves them through the document link', async () => {
  const { projectId: id } = await f.seedProject('active', { customerPartyId: party });
  const sibling = (await f.seedProject('active', { customerPartyId: party })).projectId;
  const projectFile = async () =>
    (await seedPmDocument(f.db, f.scope, { ownerType: 'project_shared_document', ownerId: id }))
      .documentId;
  const scanned = await projectFile(),
    unscanned = await projectFile(),
    infected = await projectFile(),
    removed = await projectFile(),
    otherSession = await projectFile(),
    draftOnly = await projectFile();
  const otherCustomer = (
    await seedPmDocument(f.db, f.scope, { ownerType: 'project_shared_document', ownerId: foreign })
  ).documentId;
  await f.systemTx(async (tx) => {
    for (const [doc, engine] of [
      [scanned, 'clamav'],
      [unscanned, 'none'],
    ])
      await tx
        .update(documentVersions)
        .set({ scanEngine: engine })
        .where(eq(documentVersions.documentId, doc!));
  });
  await addPmDocumentVersion(f.db, f.scope, infected, 'infected');
  await removePmDocument(f.db, f.scope, removed);
  const session = randomUUID(),
    second = randomUUID(),
    draftPackage = randomUUID();
  const sessionOwned = (
    await seedPmDocument(f.db, f.scope, { ownerType: 'uat_package', ownerId: second })
  ).documentId;
  const sent = { status: 'sent_to_customer' as const, sentAt: new Date(), sentBy: f.users.pm };
  await f.systemTx((tx) =>
    tx.insert(uatSessions).values([
      {
        ...f.scope,
        projectId: id,
        id: session,
        title: 'Package review',
        ...sent,
        documentIds: [unscanned, infected, removed, otherCustomer, sessionOwned, scanned],
      },
      {
        ...f.scope,
        projectId: id,
        id: second,
        title: 'Second review',
        ...sent,
        documentIds: [otherSession, sessionOwned],
      },
      {
        ...f.scope,
        projectId: id,
        id: draftPackage,
        title: 'Draft package',
        documentIds: [draftOnly],
      },
    ]),
  );
  const expected = [
    { documentId: unscanned, fileName: 'signed-1.pdf', scanned: false },
    { documentId: scanned, fileName: 'signed-1.pdf', scanned: true },
  ];
  const one = await http(id, '/uat/' + session).expect(200);
  expect(PortalUatSessionSchema.parse(one.body).documents).toEqual(expected);
  const all = PortalUatSessionSchema.array().parse((await http(id, '/uat').expect(200)).body);
  expect(Object.fromEntries(all.map((s) => [s.id, s.documents.map((d) => d.documentId)]))).toEqual({
    [session]: [unscanned, scanned],
    [second]: [otherSession, sessionOwned],
  });
  const versions = await owner.query<{ id: string; storage_key: string }>(
    'select id, storage_key from app.document_versions where document_id = any($1)',
    [[scanned, unscanned]],
  );
  for (const forbidden of [
    ...versions.rows.flatMap((v) => [v.id, v.storage_key]),
    'clamav',
    'uploadedBy',
    'createdBy',
    'ownerType',
    'project_shared_document',
  ])
    expect(one.text).not.toContain(forbidden);

  const link = (project: string, doc: string) => http(project, '/documents/' + doc + '/link');
  const hidden = (await link(id, randomUUID()).expect(404)).text;
  for (const doc of [scanned, unscanned, otherSession, sessionOwned])
    await link(id, doc).expect(200);
  for (const doc of [infected, removed, otherCustomer, draftOnly])
    expect((await link(id, doc).expect(404)).text).toBe(hidden);
  for (const doc of [scanned, unscanned])
    expect((await link(sibling, doc).expect(404)).text).toBe(hidden);
  await addPmDocumentVersion(f.db, f.scope, scanned, 'quarantined');
  expect(
    PortalUatSessionSchema.parse((await http(id, '/uat/' + session).expect(200)).body).documents,
  ).toEqual([expected[0]]);
  expect((await link(id, scanned).expect(404)).text).toBe(hidden);
});
