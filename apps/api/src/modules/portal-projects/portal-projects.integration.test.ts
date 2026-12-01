// Exercise the mounted portal module against migrated Postgres. Substitute the request identity and
// external transports, keeping the permission decision, queries, domain services and transactions real.
import 'reflect-metadata';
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
import { afterAll, beforeAll, it, expect } from 'vitest';
import { configureApp } from '../../app.setup';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { can } from '../../platform/authz/can';
import { CAN_KEY } from '../../platform/authz/decorators';
import { AuditModule } from '../../platform/audit/audit.module';
import { AuditService } from '../../platform/audit/audit.service';
import { NotifyModule } from '../../platform/notify/notify.module';
import { NotifyService } from '../../platform/notify/notify.service';
import { DB } from '../../platform/db/db.module';
import { PmSharedDocumentsModule } from '../pm/milestones/shared-documents/pm-shared-documents.module';
import { SignedLinks } from '../../platform/documents/signed-link';
import { DocumentsService } from '../../platform/documents/documents.service';
import { ProjectsCaller } from '../projects/projects.caller';
import { createProjectsFixture, type ProjectsFixture } from '../projects/test/projects.fixture';
import { ChangeRequestsModule } from '../change-requests/change-requests.module';
import { ChangeRequestsService } from '../change-requests/change-requests.service';
import { PmMilestonesModule } from '../pm/milestones/pm-milestones.module';
import { PmMilestonesService } from '../pm/milestones/pm-milestones.service';
import { ProjectSharedDocumentsService } from '../pm/milestones/shared-documents/project-shared-documents.service';
import {
  seedPmDocument,
  addPmDocumentVersion,
  removePmDocument,
} from '../pm/milestones/testing/pm-documents.seed';
import { UatModule } from '../uat/uat.module';
import { UatService } from '../uat/uat.service';
import { PortalProjectsModule } from './portal-projects.module';

let database: TestDatabase, owner: Pool, pool: Pool, f: ProjectsFixture, app: INestApplication;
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
function identity() {
  const base = f.caller.current();
  return {
    ...base,
    principal: {
      ...base.principal,
      userId: customerUserId,
      idpOrgId: customerOrgId,
      orgKind: 'customer' as const,
      partyId: party,
      roles: [role],
      grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<
        Permission,
        AccessScope
      >,
    },
    actor: { kind: 'user' as const, id: customerUserId, correlationId: 'portal-test' },
  };
}
@Module({})
class EmptyDependencies {}
beforeAll(async () => {
  database = await createTestDatabase();
  owner = new Pool({ connectionString: database.ownerUrl });
  pool = new Pool({ connectionString: database.appUrl });
  f = await createProjectsFixture({ db: drizzle({ client: pool }), ownerPool: owner });
  const project = await f.seedProject('active');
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
      { ...scoped, id: mid, seq: 1, title: 'Delivery', customerVisible: true },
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
  const acceptance = new UatService(f.db, f.caller, f.lifecycle, {} as never, f.approvals);
  const docs = new DocumentsService(
    f.db,
    {} as never,
    new SignedLinks(randomUUID(), { claim: () => Promise.resolve(true) }),
    {} as never,
    {} as never,
    f.audit,
  );
  new PmSharedDocumentsModule(f.db, docs).onModuleInit();
  const deps = new Map<unknown, unknown>([
    [DB, f.db],
    [AuditService, f.audit],
    [NotifyService, notice],
    [ChangeRequestsService, changes],
    [UatService, acceptance],
    [PmMilestonesService, new PmMilestonesService(f.db, {} as never)],
    [ProjectSharedDocumentsService, new ProjectSharedDocumentsService(f.db, {} as never, docs)],
  ]);
  const builder = Test.createTestingModule({ imports: [PortalProjectsModule] });
  for (const mod of [
    AuditModule,
    NotifyModule,
    ChangeRequestsModule,
    UatModule,
    PmMilestonesModule,
  ])
    builder.overrideModule(mod).useModule(EmptyDependencies);
  const nest = await builder
    .overrideProvider(ProjectsCaller)
    .useValue({ current: identity })
    .useMocker((token) => deps.get(token))
    .compile();
  app = nest.createNestApplication();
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
  role = 'customer_user';
  try {
    const path = '/uat/' + id + '/observations',
      created = await http(projectId, path, body, key).expect(201);
    expect((await http(projectId, path, body, key)).body).toEqual(created.body);
    expect((await http(projectId, '/uat/' + id)).body).toMatchObject({
      version: 2,
      observations: [created.body],
    });
  } finally {
    role = 'customer_admin';
  }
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
  const result = await http(projectId, '/milestones/' + mid + '/sign-off', {
    signoffDocumentId: file,
  }).expect(201);
  expect(PortalProjectMilestoneSchema.parse(result.body).status).toBe('accepted');
  const project = PortalProjectSummarySchema.parse((await http(projectId).expect(200)).body);
  expect(project.progressPct).toBe(100);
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
  expect(f.notify.notifyUser).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      userId: f.users.pm,
      dedupeKey: 'portal.document.shared:' + share.id,
    }),
  );
  const events = await owner.query(
    'select action from audit.audit_events where entity_id=$1 and action=$2',
    [share.id, 'portal.document.shared'],
  );
  expect(events.rows).toHaveLength(1);
  await http(projectId, path).expect(200);
  expect((await http(projectId, '/documents')).body).toEqual([share]);
  for (const status of ['quarantined', 'infected'] as const) {
    await addPmDocumentVersion(f.db, f.scope, file, status);
    expect((await http(projectId, path).expect(404)).text).toBe(hidden);
  }
  await removePmDocument(f.db, f.scope, file);
  expect((await http(projectId, '/documents')).body).toEqual([]);
  expect((await http(projectId, path).expect(404)).text).toBe(hidden);
});
