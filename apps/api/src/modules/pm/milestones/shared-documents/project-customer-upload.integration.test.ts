// Check customer uploads through the actual documents platform and project owner registration.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { documents } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Pool } from 'pg';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { beforeAll, afterAll, it, expect } from 'vitest';
import { AuthzService } from '../../../../platform/authz/authz.service';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import {
  runWithRequestStore,
  bindPrincipal,
  bindIdentity,
} from '../../../../platform/tenancy/request-context';
import { withTx } from '../../../../platform/db/tx';
import {
  createProjectsFixture,
  type ProjectsFixture,
} from '../../../projects/test/projects.fixture';
import { pmPrincipal } from '../../testing/pm.fixture';
import { seedPmDocument } from '../testing/pm-documents.seed';
import { PmSharedDocumentsModule } from './pm-shared-documents.module';
let database: TestDatabase,
  owner: Pool,
  pool: Pool,
  f: ProjectsFixture,
  docs: DocumentsService,
  project: string,
  party: string,
  staffFile: string;
const meta = { filename: 'evidence.pdf', declaredMime: 'application/pdf', sizeBytes: 32 };
beforeAll(async () => {
  database = await createTestDatabase();
  owner = new Pool({ connectionString: database.ownerUrl });
  pool = new Pool({ connectionString: database.appNoRlsUrl });
  f = await createProjectsFixture({ db: drizzle({ client: pool }), ownerPool: owner });
  const seeded = await f.seedProject('active');
  project = seeded.projectId;
  party = seeded.customerPartyId;
  docs = new DocumentsService(
    f.db,
    {} as never,
    {} as never,
    {} as never,
    new AuthzService(f.db, {} as never),
    f.audit,
  );
  new PmSharedDocumentsModule(f.db, docs).onModuleInit();
  staffFile = (
    await seedPmDocument(f.db, f.scope, { ownerType: 'project_shared_document', ownerId: project })
  ).documentId;
  await f.systemTx((tx) =>
    tx.update(documents).set({ createdBy: f.users.pm }).where(eq(documents.id, staffFile)),
  );
});
afterAll(async () => {
  await Promise.all([owner?.end(), pool?.end()]);
  await database?.drop();
});
function call<T>(kind: 'customer' | 'vendor', partyId: string, fn: () => Promise<T>) {
  const p = {
    ...pmPrincipal('customer_user', {
      scope: { ...f.scope, idpOrgId: f.idpOrgId },
      userId: f.users.otherPm,
    }),
    orgKind: kind,
    partyId,
  };
  return runWithRequestStore('upload-test', () => {
    bindIdentity({
      ...f.scope,
      orgKind: p.orgKind,
      partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: [...p.roles],
      departmentId: null,
      tokenExp: Date.now() / 1000 + 60,
    });
    bindPrincipal(p);
    return fn();
  });
}
function upload(id: string) {
  return withTx(
    f.db,
    f.scope,
    { kind: 'user', id: f.users.otherPm, correlationId: 'upload-test' },
    (tx) => docs.create(tx, { ...meta, ownerType: 'project_shared_document', ownerId: id }),
  );
}
it('allows a customer to create their own file on an open project', async () => {
  expect(await call('customer', party, () => upload(project))).toHaveProperty('versionId');
});
it.each(['completed', 'cancelled'] as const)(
  'refuses new files on a %s project',
  async (status) => {
    const closed = await f.seedProject(status, { customerPartyId: party });
    await expect(call('customer', party, () => upload(closed.projectId))).rejects.toMatchObject({
      status: 403,
    });
  },
);
it('refuses a different party and a vendor', async () => {
  await expect(call('customer', randomUUID(), () => upload(project))).rejects.toMatchObject({
    status: 403,
  });
  await expect(call('vendor', party, () => upload(project))).rejects.toMatchObject({ status: 403 });
});
it('refuses a new version or removal of a staff file', async () => {
  const who = {
    scope: f.scope,
    actor: { kind: 'user' as const, id: f.users.otherPm, correlationId: 'upload-test' },
  };
  await expect(
    call('customer', party, () =>
      withTx(f.db, who.scope, who.actor, (tx) => docs.createVersion(tx, staffFile, meta)),
    ),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    call('customer', party, () => docs.remove(staffFile, { who })),
  ).rejects.toMatchObject({ status: 403 });
});
