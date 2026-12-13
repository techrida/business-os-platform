// The employee-document owner policy (P7 unit H07, section 8d) with the 12 December 2026 security corrections:
// who reaches the kernel files of an employee document, how a creation's reservation is contained, and how a
// redeemed download is reauthorized. Real Postgres, the real DocumentsService, storage and owner policy; the
// version verdict is the one the service writes when the deployment runs with the scan off (DOCUMENTS_SCAN_MODE).
// Needs Docker. Run:
// pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-document.policy.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { AccessScope, Permission } from '@bos/contracts';
import {
  createStaffUser,
  createTenantWithEntity,
  documents as documentsTable,
  employeeDocumentTypes,
  employeeDocuments,
  employees,
  rolePermissions,
} from '@bos/db';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { READ_ONLY, requestTx, systemActor, withTx } from '../../platform/db/tx';
import {
  EMPLOYEE_DOCUMENT_OWNER_TYPE,
  type EmployeeDocumentOwner,
} from './employee-document.policy';
import {
  addEmployeeDocument,
  addEmployeeRow,
  addStaffUser,
  closeEmployeeDocumentsWorld,
  createEmployeeDocumentsWorld,
  deactivateUser,
  EMPLOYEE_DOCUMENT_PDF,
  removeMembership,
  type EmployeeDocumentsWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: EmployeeDocumentsWorld;

beforeAll(async () => {
  world = await createEmployeeDocumentsWorld(drizzle);
});

afterAll(async () => {
  await closeEmployeeDocumentsWorld(world);
});

const resource = (p: keyof EmployeeDocumentsWorld['principals'], ownerId: string) =>
  world.inRequest(world.principals[p], () => world.policy.resource(world.scope, ownerId));

const reauthorize = (doc: { id: string; documentId: string; versionId: string }, userId: string) =>
  withTx(
    world.db,
    world.scope,
    systemActor('people.download'),
    (tx) =>
      world.policy.reauthorizeDownload(
        tx,
        world.scope,
        doc.id,
        doc.documentId,
        doc.versionId,
        userId,
      ),
    READ_ONLY,
  );

/**
 * The request principal that issues a token. Only the ISSUANCE step below uses these grants: the current
 * `issueLink` still reads the request principal, exactly as it does in production. Every reauthorization in this
 * file reads the current user, membership and role rows from the database; no principal grant stands in for it.
 */
const readerForIssuance = (userId: string): Principal => ({
  userId,
  zitadelUserId: `zitadel-${userId}`,
  tenantId: world.scope.tenantId,
  organizationId: world.scope.organizationId,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: world.idpOrgId,
  roles: [],
  departmentId: null,
  level: 'staff',
  status: 'active',
  grants: new Map<Permission, AccessScope>([['employee.document.read', 'own']]),
});

const issueToken = async (doc: { versionId: string; documentId: string }, userId: string) => {
  const link = await world.inRequest(readerForIssuance(userId), () =>
    world.documents.issueLink(world.scope, doc.versionId, doc.documentId),
  );
  return link.url.replace('/v1/files/', '');
};

async function expectDownload(token: string): Promise<void> {
  const result = await world.documents.openDownload(token);
  const chunks: Buffer[] = [];
  for await (const chunk of result.stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks)).toEqual(EMPLOYEE_DOCUMENT_PDF());
}

const expectDeniedDownload = (token: string) =>
  expect(world.documents.openDownload(token)).rejects.toMatchObject({ status: 404 });

describe('P1-P4: who reads an employee document', () => {
  it('P1: HR reads a shared and an HR-only file', async () => {
    const shared = await addEmployeeDocument(world, { visibility: 'shared_with_employee' });
    const hrOnly = await addEmployeeDocument(world, {
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });
    for (const doc of [shared, hrOnly]) {
      await expect(resource('hr', doc.id)).resolves.toEqual({
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        ownerUserId: world.users.selfUserId,
      });
    }
  });

  it('P2: the employee reads her shared file and not her HR-only file', async () => {
    const shared = await addEmployeeDocument(world, { visibility: 'shared_with_employee' });
    const hrOnly = await addEmployeeDocument(world, {
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });
    await expect(resource('self', shared.id)).resolves.not.toBeNull();
    await expect(resource('self', hrOnly.id)).resolves.toBeNull();
  });

  it('P3: a manager reads none', async () => {
    const shared = await addEmployeeDocument(world, { visibility: 'shared_with_employee' });
    const hrOnly = await addEmployeeDocument(world, {
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });
    await expect(resource('manager', shared.id)).resolves.toBeNull();
    await expect(resource('manager', hrOnly.id)).resolves.toBeNull();
  });

  it('P4: Finance reads none, even with documents.read', async () => {
    const shared = await addEmployeeDocument(world, { visibility: 'shared_with_employee' });
    const hrOnly = await addEmployeeDocument(world, {
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });
    await expect(resource('finance', shared.id)).resolves.toBeNull();
    await expect(resource('finance', hrOnly.id)).resolves.toBeNull();
  });

  it('P5: a removed row, an unknown id and a call outside a request are not reachable', async () => {
    const removed = await addEmployeeDocument(world, { removed: true });
    await expect(resource('hr', removed.id)).resolves.toBeNull();
    await expect(resource('hr', randomUUID())).resolves.toBeNull();
    // No request principal: nothing to decide for, so no ref leaks.
    await expect(world.policy.resource(world.scope, removed.id)).resolves.toBeNull();
  });

  it('does not expose a real employee document across tenant scopes', async () => {
    const foreign = await createTenantWithEntity(world.appPool);
    const foreignScope = {
      tenantId: foreign.tenantId,
      organizationId: foreign.organizationId,
    };
    const { userId: foreignUserId } = await createStaffUser(world.appPool, {
      ...foreignScope,
      idpOrgId: foreign.idpOrgId,
      roleKeys: ['hr'],
    });
    const employeeId = await addEmployeeRow(
      { db: world.db, scope: foreignScope },
      { userId: foreignUserId, legalName: 'Foreign employee' },
    );
    const ownerId = randomUUID();
    const documentId = randomUUID();
    await withTx(world.db, foreignScope, systemActor('test'), async (tx) => {
      const [type] = await tx
        .insert(employeeDocumentTypes)
        .values({
          ...foreignScope,
          name: 'Foreign contract',
          defaultVisibility: 'shared_with_employee',
          tracksExpiry: false,
          retentionClass: 'employment_file',
        })
        .returning({ id: employeeDocumentTypes.id });
      await tx.insert(documentsTable).values({
        id: documentId,
        ...foreignScope,
        ownerType: EMPLOYEE_DOCUMENT_OWNER_TYPE,
        ownerId,
        createdBy: foreignUserId,
      });
      await tx.insert(employeeDocuments).values({
        id: ownerId,
        ...foreignScope,
        employeeId,
        documentId,
        docTypeId: type!.id,
        visibility: 'shared_with_employee',
        addedBy: foreignUserId,
      });
    });

    const foreignHr: Principal = {
      ...world.principals.hr,
      userId: foreignUserId,
      tenantId: foreign.tenantId,
      organizationId: foreign.organizationId,
      idpOrgId: foreign.idpOrgId,
    };
    await expect(
      world.inRequest(foreignHr, () => world.policy.resource(foreignScope, ownerId)),
    ).resolves.toMatchObject({
      tenantId: foreign.tenantId,
      organizationId: foreign.organizationId,
      ownerUserId: foreignUserId,
    });
    await expect(resource('hr', ownerId)).resolves.toBeNull();
  });
});

describe('P6-P7: creation reservations and the generic routes', () => {
  const owner = (): EmployeeDocumentOwner => ({
    employeeId: world.employees.selfEmployeeId,
    employeeUserId: world.users.selfUserId,
    documentId: null,
    visibility: 'shared_with_employee',
    status: 'active',
  });

  it('P6: a reserved row is reachable and attachable only inside its request', async () => {
    const ownerId = randomUUID();
    await world.inRequest(world.principals.hr, async () => {
      const { actor } = requestTx();
      await withTx(world.db, world.scope, actor, async (tx) => {
        await world.policy.withReservation(world.scope, actor, tx, ownerId, owner(), async () => {
          await expect(world.policy.resource(world.scope, ownerId)).resolves.toEqual({
            tenantId: world.scope.tenantId,
            organizationId: world.scope.organizationId,
            ownerUserId: world.users.selfUserId,
          });
          await expect(world.policy.canAttach(world.scope, ownerId, tx)).resolves.toBe(true);
        });
        // After the reservation: the uncommitted row is gone from the kernel's view.
        await expect(world.policy.resource(world.scope, ownerId)).resolves.toBeNull();
        await expect(world.policy.canAttach(world.scope, ownerId, tx)).resolves.toBe(false);
      });
    });
  });

  it('P7: the generic create cannot attach a second file to an existing row', async () => {
    const existing = await addEmployeeDocument(world);
    await expect(
      world.inRequest(world.principals.hr, () => {
        const { actor } = requestTx();
        return withTx(world.db, world.scope, actor, (tx) =>
          world.documents.create(tx, {
            ownerType: EMPLOYEE_DOCUMENT_OWNER_TYPE,
            ownerId: existing.id,
            filename: 'second.pdf',
            declaredMime: 'application/pdf',
            sizeBytes: 5,
          }),
        );
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    const count = await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      const rows = await tx
        .select({ id: documentsTable.id })
        .from(documentsTable)
        .where(
          and(
            eq(documentsTable.ownerType, EMPLOYEE_DOCUMENT_OWNER_TYPE),
            eq(documentsTable.ownerId, existing.id),
          ),
        );
      return rows.length;
    });
    expect(count).toBe(1);
  });

  it('keeps a reservation to its own scope, transaction and request, and refuses a second one', async () => {
    const ownerId = randomUUID();
    await world.inRequest(world.principals.hr, async () => {
      const { actor } = requestTx();
      await withTx(world.db, world.scope, actor, async (tx) => {
        await world.policy.withReservation(world.scope, actor, tx, ownerId, owner(), async () => {
          // A foreign entity of the same tenant, and a foreign tenant.
          await expect(
            world.policy.canAttach(
              { tenantId: world.scope.tenantId, organizationId: randomUUID() },
              ownerId,
              tx,
            ),
          ).resolves.toBe(false);
          await expect(
            world.policy.canAttach(
              { tenantId: randomUUID(), organizationId: randomUUID() },
              ownerId,
              tx,
            ),
          ).resolves.toBe(false);
          // The same scope, but a different transaction (read-only: it must not queue behind the outer
          // transaction's tenant audit lock).
          await withTx(
            world.db,
            world.scope,
            actor,
            async (otherTx) => {
              await expect(world.policy.canAttach(world.scope, ownerId, otherTx)).resolves.toBe(
                false,
              );
            },
            READ_ONLY,
          );
          // The same scope and transaction, but another request's principal.
          await expect(
            world.inRequest(world.principals.self, () =>
              world.policy.resource(world.scope, ownerId),
            ),
          ).resolves.toBeNull();
          // A second reservation for the same owner id.
          await expect(
            world.policy.withReservation(world.scope, actor, tx, ownerId, owner(), async () =>
              Promise.resolve(undefined),
            ),
          ).rejects.toBeInstanceOf(ConflictException);
        });
      });
    });
  });

  it('requires the exact stored kernel document for an existing attachment', async () => {
    const existing = await addEmployeeDocument(world);
    await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      await expect(
        world.policy.canAttach(world.scope, existing.id, tx, randomUUID()),
      ).resolves.toBe(false);
      await expect(
        world.policy.canAttach(world.scope, existing.id, tx, existing.documentId),
      ).resolves.toBe(true);
    });
  });
});

describe('K1: signed links', () => {
  it('K1: the signed link is refused for the employee on an HR-only file', async () => {
    const hrOnly = await addEmployeeDocument(world, {
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });
    await expect(
      world.inRequest(world.principals.self, () =>
        world.documents.issueLink(world.scope, hrOnly.versionId, hrOnly.documentId),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    const link = await world.inRequest(world.principals.hr, () =>
      world.documents.issueLink(world.scope, hrOnly.versionId, hrOnly.documentId),
    );
    expect(link.url).toMatch(/^\/v1\/files\//);
  });
});

describe('reauthorizing a redeemed download', () => {
  it('needs the current owner, document, version and live reader grants', async () => {
    const shared = await addEmployeeDocument(world, { visibility: 'shared_with_employee' });
    const hrOnly = await addEmployeeDocument(world, {
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });

    await expect(reauthorize(shared, world.users.hrUserId)).resolves.toBe(true);
    await expect(reauthorize(hrOnly, world.users.hrUserId)).resolves.toBe(true);
    await expect(reauthorize(shared, world.users.selfUserId)).resolves.toBe(true);
    // The employee's own read grant does not open an HR-only file.
    await expect(reauthorize(hrOnly, world.users.selfUserId)).resolves.toBe(false);
    // Another person's `own` read grant does not reach this employee's file.
    await expect(reauthorize(shared, world.users.otherUserId)).resolves.toBe(false);
    await expect(reauthorize(shared, world.users.managerUserId)).resolves.toBe(false);
    await expect(reauthorize(shared, world.users.financeUserId)).resolves.toBe(false);
    // A removed document is not reauthorized.
    const removed = await addEmployeeDocument(world, { removed: true });
    await expect(reauthorize(removed, world.users.hrUserId)).resolves.toBe(false);
  });

  it('refuses a wrong document or version identity', async () => {
    const shared = await addEmployeeDocument(world);
    const wrongDocument = await withTx(
      world.db,
      world.scope,
      systemActor('people.download'),
      (tx) =>
        world.policy.reauthorizeDownload(
          tx,
          world.scope,
          shared.id,
          randomUUID(),
          shared.versionId,
          world.users.hrUserId,
        ),
      READ_ONLY,
    );
    expect(wrongDocument).toBe(false);
    const wrongVersion = await withTx(
      world.db,
      world.scope,
      systemActor('people.download'),
      (tx) =>
        world.policy.reauthorizeDownload(
          tx,
          world.scope,
          shared.id,
          shared.documentId,
          randomUUID(),
          world.users.hrUserId,
        ),
      READ_ONLY,
    );
    expect(wrongVersion).toBe(false);
    const wrongOwner = await withTx(
      world.db,
      world.scope,
      systemActor('people.download'),
      (tx) =>
        world.policy.reauthorizeDownload(
          tx,
          world.scope,
          randomUUID(),
          shared.documentId,
          shared.versionId,
          world.users.hrUserId,
        ),
      READ_ONLY,
    );
    expect(wrongOwner).toBe(false);
  });
});

describe('a download token issued before the reader lost authority', () => {
  it('redeems while permitted, then refuses a previously issued link after visibility changes', async () => {
    const userId = await addStaffUser(world, ['marketing']);
    const employeeId = await addEmployeeRow(world, { userId, legalName: 'Restricted Reader' });
    const doc = await addEmployeeDocument(world, {
      employeeId,
      visibility: 'shared_with_employee',
    });
    const permittedControl = await issueToken(doc, userId);
    const issuedBeforeChange = await issueToken(doc, userId);
    await expectDownload(permittedControl);

    // HR restricts the row after the token was issued: the employee no longer holds the restricted grant.
    await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      await tx
        .update(employeeDocuments)
        .set({ visibility: 'hr_only', updatedAt: new Date() })
        .where(eq(employeeDocuments.id, doc.id));
    });
    await expectDeniedDownload(issuedBeforeChange);
    // HR still reads the file. Issuance uses HR's live grants; the employee's own read cannot open an HR-only file.
    const hrLink = await world.inRequest(world.principals.hr, () =>
      world.documents.issueLink(world.scope, doc.versionId, doc.documentId),
    );
    await expectDownload(hrLink.url.replace('/v1/files/', ''));
  });

  it('refuses a token after the employee login is reassigned', async () => {
    const userId = await addStaffUser(world, ['operations_officer']);
    const replacementUserId = await addStaffUser(world, ['sales']);
    const employeeId = await addEmployeeRow(world, { userId, legalName: 'Moved Login' });
    const doc = await addEmployeeDocument(world, { employeeId });
    const issued = await issueToken(doc, userId);

    // The employee record now names another login: the old reader's `own` grant no longer reaches it.
    await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      await tx
        .update(employees)
        .set({ userId: replacementUserId, updatedAt: new Date() })
        .where(eq(employees.id, employeeId));
    });
    await expectDeniedDownload(issued);
  });

  it('redeems an allowed token, then refuses another issued token after the reader grant is revoked', async () => {
    const userId = await addStaffUser(world, ['warehouse']);
    const employeeId = await addEmployeeRow(world, { userId, legalName: 'Revoked Reader' });
    const doc = await addEmployeeDocument(world, { employeeId });
    const permittedControl = await issueToken(doc, userId);
    const issuedBeforeRevocation = await issueToken(doc, userId);
    await expectDownload(permittedControl);

    // Take the role row away: `RoleCache.tableOn(tx)` reads the rows on this transaction, never the cached entry.
    await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      await tx
        .delete(rolePermissions)
        .where(
          and(
            eq(rolePermissions.tenantId, world.scope.tenantId),
            eq(rolePermissions.roleKey, 'warehouse'),
          ),
        );
    });
    await expectDeniedDownload(issuedBeforeRevocation);
  });
});

describe('the access service reads live staff rows', () => {
  it('lists active staff with the grants their current roles give', async () => {
    const readers = await withTx(world.db, world.scope, systemActor('test'), (tx) =>
      world.access.readers(tx, world.scope),
    );
    const ids = readers.map((r) => r.userId);
    expect(ids).toEqual(expect.arrayContaining([world.users.hrUserId, world.users.selfUserId]));
    const hr = readers.find((r) => r.userId === world.users.hrUserId);
    expect(hr?.grants.has('employee.document.write')).toBe(true);
    expect(hr?.grants.has('employee.document.restricted.read')).toBe(true);
    const self = readers.find((r) => r.userId === world.users.selfUserId);
    expect(self?.grants.get('employee.document.read')).toBe('own');
  });

  it('fails closed for an inactive user and for a user with no membership', async () => {
    const inactiveUserId = await addStaffUser(world, ['sales']);
    await deactivateUser(world, inactiveUserId);
    await expect(
      withTx(world.db, world.scope, systemActor('test'), (tx) =>
        world.access.reader(tx, world.scope, inactiveUserId),
      ),
    ).resolves.toBeNull();

    const memberlessUserId = await addStaffUser(world, ['sales']);
    await removeMembership(world, memberlessUserId);
    const memberless = await withTx(world.db, world.scope, systemActor('test'), (tx) =>
      world.access.reader(tx, world.scope, memberlessUserId),
    );
    expect(memberless?.grants.has('employee.document.read') ?? false).toBe(false);
  });
});
