// Integration tests for shared project documents and the PM document owner policies (P5-U4 stream D), against a real
// Postgres (createTestDatabase: real migrations, the real bos_app role). Real: DocumentsService (disk storage on a temp
// dir, SignedLinks with an in-memory store) with both owner policies registered by PmSharedDocumentsModule's own
// onModuleInit, so the customer download goes through the real issueLinkForOwner; the controller behind configureApp
// and ErrorBodyFilter. Faked: the request caller (PmCaller), the scan queue, documents' authz and audit ports (the
// paths under test never call them); the upload and read rules run on a second DocumentsService with the real
// AuthzService and a bound request principal. The route check (@Can) is asserted as metadata. Document rows are
// seeded as a finished scan leaves them (pm-documents.seed.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/pm/milestones/shared-documents/pm-shared-documents.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type Permission, SignedLinkDtoSchema } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Queue } from 'bullmq';
import { type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthzService } from '../../../../platform/authz/authz.service';
import { CAN_KEY } from '../../../../platform/authz/decorators';
import type { Principal } from '../../../../platform/authz/principal';
import type { RoleCache } from '../../../../platform/authz/role-cache';
import type { Db } from '../../../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { type LinkStore, SignedLinks } from '../../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../../platform/documents/storage.adapter';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../../platform/tenancy/request-context';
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
import {
  addPmDocumentVersion,
  removePmDocument,
  seedPmDocument,
  type SeedScanStatus,
} from '../testing/pm-documents.seed';
import {
  drizzleProjectOwnerLoader,
  drizzleTeamLookup,
  drizzleWorkItemOwnerLoader,
  PM_WORK_ITEM_OWNER_TYPE,
  PmWorkItemOwnerPolicy,
  PROJECT_SHARED_DOCUMENT_OWNER_TYPE,
  ProjectSharedDocumentOwnerPolicy,
} from './pm-document-owner.policies';
import { PmSharedDocumentsModule } from './pm-shared-documents.module';
import { ProjectSharedDocumentsController } from './project-shared-documents.controller';
import { ProjectSharedDocumentsService } from './project-shared-documents.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'a-pm-shared-documents-test-secret-of-32-plus-chars';

class MemoryStore implements LinkStore {
  private readonly keys = new Set<string>();
  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let storageRoot: string;
let documents: DocumentsService;
let shared: ProjectSharedDocumentsService;
let a: PmSeededProject;
/** Another project of the same entity, with its own customer. */
let b: PmSeededProject;
/** A project of another tenant. */
let foreign: PmSeededProject;
let aWorkItemId: string;
let bWorkItemId: string;
let state: PmCallerState;
let t: PmTestApp;

const seedActor = () => systemActor('pm-shared-documents-test');

function exec(scope: TxScope, query: SQL) {
  return withTx(db, scope, seedActor(), (tx) => tx.execute(query));
}

async function seedWorkItem(p: PmSeededProject): Promise<string> {
  const { rows } = await exec(
    p.scope,
    sql`INSERT INTO app.pm_work_items (tenant_id, organization_id, project_id, sequence_id, name, state_id)
        VALUES (${p.scope.tenantId}::uuid, ${p.scope.organizationId}::uuid, ${p.projectId}::uuid,
          (SELECT COALESCE(MAX(sequence_id), 0) + 1 FROM app.pm_work_items WHERE project_id = ${p.projectId}::uuid),
          'Build the API', ${p.states.unstarted}::uuid)
        RETURNING id`,
  );
  return (rows[0] as { id: string }).id;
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

const projectDoc = (p: PmSeededProject, status: SeedScanStatus = 'clean') =>
  seedPmDocument(
    db,
    p.scope,
    { ownerType: PROJECT_SHARED_DOCUMENT_OWNER_TYPE, ownerId: p.projectId },
    status,
  );

const pmo = () => pmPrincipal('pmo', { scope: a.scope, userId: a.pmUserId });
const base = (projectId = a.projectId) => `/v1/pm/projects/${projectId}/shared-documents`;

function publish(documentId: string, kind = 'deliverable', projectId = a.projectId) {
  return request(t.baseUrl).post(base(projectId)).send({ documentId, kind });
}

function expectRule(res: request.Response, status: number, rule: string): void {
  expect(res.status, res.text).toBe(status);
  expect(
    (res.body as { error: { details?: Record<string, unknown> } }).error.details,
  ).toMatchObject({ [PM_RULE_DETAIL]: rule });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 6 });
  db = drizzle({ client: appPool });
  a = await seedPmProject(appPool, db);
  b = await seedPmProject(appPool, db, { scope: a.scope, name: 'Office move' });
  foreign = await seedPmProject(appPool, db);
  aWorkItemId = await seedWorkItem(a);
  bWorkItemId = await seedWorkItem(b);

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-pm-shared-documents-'));
  documents = new DocumentsService(
    db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  // The module's own registration code, on this DocumentsService.
  new PmSharedDocumentsModule(db, documents).onModuleInit();

  state = pmCallerState(pmo());
  t = await buildPmTestApp({
    db,
    callerState: state,
    controllers: [ProjectSharedDocumentsController],
    providers: [ProjectSharedDocumentsService, { provide: DocumentsService, useValue: documents }],
  });
  shared = t.moduleRef.get(ProjectSharedDocumentsService);
});

afterAll(async () => {
  await t?.close();
  await appPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

beforeEach(() => {
  actAs(state, pmo());
});

describe('module wiring and route permissions', () => {
  it('registers both PM owner types on DocumentsService', () => {
    for (const ownerType of [PROJECT_SHARED_DOCUMENT_OWNER_TYPE, PM_WORK_ITEM_OWNER_TYPE]) {
      expect(() => {
        documents.registerOwner({ ownerType } as DocumentOwnerPolicy);
      }).toThrow(`document owner type "${ownerType}" is already registered`);
    }
  });

  it('reads need project.read; publish and revoke need project.milestone.write', () => {
    const reflector = new Reflector();
    const proto = ProjectSharedDocumentsController.prototype;
    const expected: [keyof ProjectSharedDocumentsController, Permission][] = [
      ['list', 'project.read'],
      ['publish', 'project.milestone.write'],
      ['revoke', 'project.milestone.write'],
    ];
    for (const [handler, permission] of expected) {
      expect(reflector.get<Permission>(CAN_KEY, proto[handler]), handler).toBe(permission);
    }
  });
});

describe('publish, list and revoke', () => {
  it('publishes a clean file of the project as staff, idempotently, and lists it', async () => {
    const { documentId } = await projectDoc(a);
    const first = await publish(documentId, 'acceptance_evidence');
    expect(first.status, first.text).toBe(201);
    expect(first.body).toMatchObject({
      projectId: a.projectId,
      documentId,
      kind: 'acceptance_evidence',
      sharedBy: 'staff',
      sharedByUserId: a.pmUserId,
    });
    const again = await publish(documentId, 'other');
    expect(again.status, again.text).toBe(201);
    expect(again.body).toEqual(first.body);

    const list = await request(t.baseUrl).get(base());
    expect(list.status, list.text).toBe(200);
    const items = (list.body as { items: { documentId: string }[] }).items;
    expect(items.filter((i) => i.documentId === documentId)).toHaveLength(1);
  });

  it("publishes a clean file of one of the project's work items", async () => {
    const { documentId } = await seedPmDocument(db, a.scope, {
      ownerType: PM_WORK_ITEM_OWNER_TYPE,
      ownerId: aWorkItemId,
    });
    const res = await publish(documentId);
    expect(res.status, res.text).toBe(201);
  });

  it('refuses an in-entity file owned outside the project with 422 document_not_in_project', async () => {
    const owners: { ownerType: string; ownerId: string; scope: TxScope }[] = [
      { ownerType: 'invoice', ownerId: randomUUID(), scope: a.scope },
      { ownerType: PROJECT_SHARED_DOCUMENT_OWNER_TYPE, ownerId: b.projectId, scope: a.scope },
      { ownerType: PM_WORK_ITEM_OWNER_TYPE, ownerId: bWorkItemId, scope: a.scope },
      // Another tenant's file of a project with the same owner id is not even found in this scope.
      { ownerType: PROJECT_SHARED_DOCUMENT_OWNER_TYPE, ownerId: a.projectId, scope: foreign.scope },
    ];
    for (const owner of owners) {
      const { documentId } = await seedPmDocument(db, owner.scope, owner);
      expectRule(await publish(documentId), 422, 'document_not_in_project');
    }
  });

  it('refuses a file that never passed the scan, or was removed, with 422 document_not_clean', async () => {
    for (const status of ['quarantined', 'infected'] as const) {
      const { documentId } = await projectDoc(a, status);
      const result = await publish(documentId);
      expectRule(result, 422, 'document_not_clean');
      const { message } = (result.body as { error: { message: string } }).error;
      expect(message).toContain('file check');
      expect(message).not.toContain('virus scan');
    }
    const { documentId } = await projectDoc(a);
    await removePmDocument(db, a.scope, documentId);
    expectRule(await publish(documentId), 422, 'document_not_clean');
  });

  it('refuses a file whose newest version is infected behind an older clean one (current_version_id still set)', async () => {
    const { documentId, versionId } = await projectDoc(a);
    await addPmDocumentVersion(db, a.scope, documentId, 'infected');
    const { rows } = await exec(
      a.scope,
      sql`SELECT current_version_id AS id FROM app.documents WHERE id = ${documentId}::uuid`,
    );
    expect((rows[0] as { id: string }).id).toBe(versionId);
    expectRule(await publish(documentId), 422, 'document_not_clean');
  });

  it('revokes a shared file (204), then answers 404 for it', async () => {
    const { documentId } = await projectDoc(a);
    expect((await publish(documentId)).status).toBe(201);
    const revoked = await request(t.baseUrl).delete(`${base()}/${documentId}`);
    expect(revoked.status, revoked.text).toBe(204);
    expect((await request(t.baseUrl).delete(`${base()}/${documentId}`)).status).toBe(404);
    const list = await request(t.baseUrl).get(base());
    const items = (list.body as { items: { documentId: string }[] }).items;
    expect(items.map((i) => i.documentId)).not.toContain(documentId);
  });

  it('answers an own-grant caller off the team 404 on the list and 403 on publish', async () => {
    const { documentId } = await projectDoc(a);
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
    expect((await publish(documentId)).status).toBe(403);
  });
});

describe('issueCustomerLink (through the real DocumentsService.issueLinkForOwner)', () => {
  const link = (documentId: string, customerPartyId = a.customerPartyId, projectId = a.projectId) =>
    shared.issueCustomerLink(a.scope, { projectId, documentId, customerPartyId });

  it('answers 404 for a clean file that was never published', async () => {
    const { documentId } = await projectDoc(a);
    await expect(link(documentId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('gives the customer a link to a published clean file', async () => {
    const { documentId } = await projectDoc(a);
    expect((await publish(documentId)).status).toBe(201);
    const dto = SignedLinkDtoSchema.parse(await link(documentId));
    expect(dto.url).toMatch(/^\/v1\/files\//);

    const workItemDoc = await seedPmDocument(db, a.scope, {
      ownerType: PM_WORK_ITEM_OWNER_TYPE,
      ownerId: aWorkItemId,
    });
    expect((await publish(workItemDoc.documentId)).status).toBe(201);
    SignedLinkDtoSchema.parse(await link(workItemDoc.documentId));
  });

  it('answers 404 for a published file whose newest version is infected or quarantined', async () => {
    for (const status of ['infected', 'quarantined'] as const) {
      const { documentId } = await projectDoc(a);
      expect((await publish(documentId)).status).toBe(201);
      await addPmDocumentVersion(db, a.scope, documentId, status);
      await expect(link(documentId)).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it("answers 404 to another customer's party, for another project, and after a revoke or a removal", async () => {
    const { documentId } = await projectDoc(a);
    expect((await publish(documentId)).status).toBe(201);
    SignedLinkDtoSchema.parse(await link(documentId));

    await expect(link(documentId, b.customerPartyId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(link(documentId, b.customerPartyId, b.projectId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(link('not-a-uuid')).rejects.toBeInstanceOf(NotFoundException);

    await removePmDocument(db, a.scope, documentId);
    await expect(link(documentId)).rejects.toBeInstanceOf(NotFoundException);

    const second = await projectDoc(a);
    expect((await publish(second.documentId)).status).toBe(201);
    expect((await request(t.baseUrl).delete(`${base()}/${second.documentId}`)).status).toBe(204);
    await expect(link(second.documentId)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('the owner policies', () => {
  const projectPolicy = () =>
    new ProjectSharedDocumentOwnerPolicy(drizzleProjectOwnerLoader(db), drizzleTeamLookup(db));
  const workItemPolicy = () => new PmWorkItemOwnerPolicy(drizzleWorkItemOwnerLoader(db));

  it("give the project's ref, with its PM as owner, and null outside the scope", async () => {
    await expect(projectPolicy().resource(a.scope, a.projectId)).resolves.toEqual({
      tenantId: a.scope.tenantId,
      organizationId: a.scope.organizationId,
      ownerUserId: a.pmUserId,
      customerPartyId: a.customerPartyId,
      sodUserIds: [],
    });
    await expect(workItemPolicy().resource(a.scope, aWorkItemId)).resolves.toMatchObject({
      ownerUserId: a.pmUserId,
    });
    await expect(projectPolicy().resource(a.scope, foreign.projectId)).resolves.toBeNull();
    await expect(workItemPolicy().resource(a.scope, randomUUID())).resolves.toBeNull();
    expect(projectPolicy()).toMatchObject({
      uploadPermission: 'project.milestone.write',
      readPermission: 'project.read',
    });
    expect(workItemPolicy()).toMatchObject({
      uploadPermission: 'pm.work_item.progress',
      readPermission: 'pm.work_item.read',
    });
  });

  it('refuse new files on a completed project, inside a transaction too, and take them on an open one', async () => {
    const done = await seedPmProject(appPool, db, { scope: a.scope, name: 'Finished job' });
    const doneItem = await seedWorkItem(done);
    await markCompleted(done.projectId);

    await expect(projectPolicy().canAttach(a.scope, a.projectId)).resolves.toBe(true);
    await expect(workItemPolicy().canAttach(a.scope, aWorkItemId)).resolves.toBe(true);
    await expect(projectPolicy().canAttach(a.scope, done.projectId)).resolves.toBe(false);
    await expect(workItemPolicy().canAttach(a.scope, doneItem)).resolves.toBe(false);
    await expect(
      withTx(db, a.scope, seedActor(), (tx) =>
        projectPolicy().canAttach(a.scope, done.projectId, tx),
      ),
    ).resolves.toBe(false);
    await expect(
      withTx(db, a.scope, seedActor(), (tx) =>
        workItemPolicy().canAttach(a.scope, aWorkItemId, tx),
      ),
    ).resolves.toBe(true);
    await expect(projectPolicy().canAttach(a.scope, randomUUID())).resolves.toBe(false);

    // Publishing on it is refused too.
    const { documentId } = await projectDoc(done);
    expectRule(await publish(documentId, 'deliverable', done.projectId), 422, 'project_read_only');
  });

  it('let no background job add files', async () => {
    await expect(projectPolicy().allowsSystemActor()).resolves.toBe(false);
    await expect(workItemPolicy().allowsSystemActor()).resolves.toBe(false);
  });
});

// Through a DocumentsService with the REAL AuthzService (can() on the request principal), so the policies' refs and
// upload grants decide, as on the generic documents routes. No principal here holds a `documents.*` grant: a pass
// is the PM rule's, never documents.read's.
describe('who may upload and read PM files (real authz)', () => {
  let guarded: DocumentsService;
  let workItemDocId: string;
  let projectDocId: string;

  const memberGrants: [Permission, 'own'][] = [
    ['project.read', 'own'],
    ['pm.work_item.read', 'own'],
    ['pm.work_item.progress', 'own'],
  ];
  /** The PM on `own` grants only, so what passes is being THE PM of this project. */
  const pm = () =>
    pmPrincipalWithGrants([...memberGrants, ['project.milestone.write', 'own']], {
      scope: a.scope,
      userId: a.pmUserId,
    });
  const assignee = () =>
    pmPrincipalWithGrants(memberGrants, { scope: a.scope, userId: a.memberUserIds[0] });
  /** On the team, not assigned; also holds `project.milestone.write` at `own`, which is not enough to upload. */
  const unassigned = () =>
    pmPrincipalWithGrants([...memberGrants, ['project.milestone.write', 'own']], {
      scope: a.scope,
      userId: a.memberUserIds[1],
    });
  const outsider = () =>
    pmPrincipalWithGrants(memberGrants, { scope: a.scope, userId: a.outsiderUserId });
  const readsAll = () =>
    pmPrincipalWithGrants(
      [
        ['project.read', 'all'],
        ['pm.work_item.read', 'all'],
      ],
      { scope: a.scope, userId: a.outsiderUserId },
    );

  function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
    return runWithRequestStore(`pm-docs-${randomUUID().slice(0, 8)}`, () => {
      bindIdentity({
        tenantId: p.tenantId,
        organizationId: p.organizationId,
        orgKind: p.orgKind,
        partyId: p.partyId,
        idpOrgId: p.idpOrgId,
        userId: p.zitadelUserId,
        roles: [...p.roles],
        departmentId: p.departmentId,
        tokenExp: Math.floor(Date.now() / 1000) + 300,
      });
      bindPrincipal(p);
      return fn();
    });
  }

  const upload = (p: Principal, ownerType: string, ownerId: string) =>
    asCaller(p, () => guarded.assertCanManage(a.scope, ownerType, ownerId));
  const read = (p: Principal, documentId: string) =>
    asCaller(p, () => guarded.get(a.scope, documentId));

  beforeAll(async () => {
    guarded = new DocumentsService(
      db,
      new DiskStorageAdapter(storageRoot),
      new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
      { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
      new AuthzService({} as Db, {} as RoleCache),
      { record: vi.fn().mockResolvedValue(undefined) },
    );
    new PmSharedDocumentsModule(db, guarded).onModuleInit();
    await exec(
      a.scope,
      sql`INSERT INTO app.pm_work_item_assignees (tenant_id, organization_id, project_id, work_item_id, user_id)
          VALUES (${a.scope.tenantId}::uuid, ${a.scope.organizationId}::uuid, ${a.projectId}::uuid,
            ${aWorkItemId}::uuid, ${a.memberUserIds[0]}::uuid)`,
    );
    workItemDocId = (
      await seedPmDocument(db, a.scope, {
        ownerType: PM_WORK_ITEM_OWNER_TYPE,
        ownerId: aWorkItemId,
      })
    ).documentId;
    projectDocId = (await projectDoc(a)).documentId;
  });

  it("work item files: the PM and the item's assignee upload and read; an unassigned team member does neither", async () => {
    for (const p of [pm(), assignee()]) {
      await expect(upload(p, PM_WORK_ITEM_OWNER_TYPE, aWorkItemId)).resolves.toBeUndefined();
      await expect(read(p, workItemDocId)).resolves.toMatchObject({ id: workItemDocId });
    }
    await expect(upload(unassigned(), PM_WORK_ITEM_OWNER_TYPE, aWorkItemId)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(read(unassigned(), workItemDocId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(read(outsider(), workItemDocId)).rejects.toBeInstanceOf(ForbiddenException);
    // `pm.work_item.read` at `all` reads any item's files, assigned or not.
    await expect(read(readsAll(), workItemDocId)).resolves.toMatchObject({ id: workItemDocId });
  });

  it('project files: the PM uploads, the team reads, and a team member with an own write grant cannot upload', async () => {
    await expect(
      upload(pm(), PROJECT_SHARED_DOCUMENT_OWNER_TYPE, a.projectId),
    ).resolves.toBeUndefined();
    await expect(
      upload(unassigned(), PROJECT_SHARED_DOCUMENT_OWNER_TYPE, a.projectId),
    ).rejects.toBeInstanceOf(ForbiddenException);

    for (const p of [pm(), assignee(), unassigned(), readsAll()]) {
      await expect(read(p, projectDocId)).resolves.toMatchObject({ id: projectDocId });
    }
    await expect(read(outsider(), projectDocId)).rejects.toBeInstanceOf(ForbiddenException);
  });

  // The two below hold `documents.*` on purpose (access#11): project files follow the project grants only.
  it('a documents read or upload grant at Everything opens no project or work item file', async () => {
    const p = pmPrincipalWithGrants(
      [
        ['documents.read', 'all'],
        ['documents.upload', 'all'],
      ],
      { scope: a.scope, userId: a.outsiderUserId },
    );
    await expect(read(p, workItemDocId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(read(p, projectDocId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(upload(p, PM_WORK_ITEM_OWNER_TYPE, aWorkItemId)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(upload(p, PROJECT_SHARED_DOCUMENT_OWNER_TYPE, a.projectId)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("an assignee who may upload still reads their own item's files without pm.work_item.read", async () => {
    const grants: [Permission, 'all' | 'own'][] = [
      ['documents.read', 'all'],
      ['pm.work_item.progress', 'own'],
    ];
    const assigned = pmPrincipalWithGrants(grants, { scope: a.scope, userId: a.memberUserIds[0] });
    const notAssigned = pmPrincipalWithGrants(grants, {
      scope: a.scope,
      userId: a.memberUserIds[1],
    });
    await expect(read(assigned, workItemDocId)).resolves.toMatchObject({ id: workItemDocId });
    await expect(read(notAssigned, workItemDocId)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('documents.read at Everything plus the project grants still reads', async () => {
    const p = pmPrincipalWithGrants(
      [
        ['documents.read', 'all'],
        ['project.read', 'all'],
        ['pm.work_item.read', 'all'],
      ],
      { scope: a.scope, userId: a.outsiderUserId },
    );
    await expect(read(p, workItemDocId)).resolves.toMatchObject({ id: workItemDocId });
    await expect(read(p, projectDocId)).resolves.toMatchObject({ id: projectDocId });
  });
});
