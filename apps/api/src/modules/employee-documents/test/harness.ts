// Test world of the employee-document policy and access tests (P7 unit H07, security correction of
// 12 December 2026). Real Postgres (one database copy per file), the real DocumentsService over a temporary
// DiskStorageAdapter with the scan off, the real owner policy and live-grant access service, real staff users,
// memberships and role rows. The lifecycle worker extends this world with the services and handlers it adds later.
// Left out of the build (src/**/test/**).
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import type { AccessScope, EmployeeDocumentVisibility, Permission, RoleKey } from '@bos/contracts';
import {
  createDb,
  createStaffUser,
  createTenantWithEntity,
  documents as documentsTable,
  documentVersions,
  employeeDocuments,
  employeeDocumentTypes,
  employees,
  rolePermissions,
  scoped,
  userEntities,
  users as usersTable,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import { principal as currentPrincipal } from '../../../platform/authz/principal';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import { tenantScopedPool, type Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { AuditPort } from '../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { EmployeeDocumentAccess } from '../employee-document-access';
import {
  EMPLOYEE_DOCUMENT_OWNER_TYPE,
  EmployeeDocumentOwnerPolicy,
} from '../employee-document.policy';

/** Drizzle comes in from the test file: a helper may not import the driver (eslint D32). */
export type Drizzle = (options: { client: never }) => Db;

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const ACTOR = 'it-employee-documents';

interface WorldUsers {
  hrUserId: string;
  selfUserId: string;
  otherUserId: string;
  financeUserId: string;
  managerUserId: string;
}

interface WorldEmployees {
  selfEmployeeId: string;
  otherEmployeeId: string;
}

interface WorldTypes {
  contract: string;
  medical: string;
}

export interface WorldPrincipals {
  hr: Principal;
  self: Principal;
  other: Principal;
  finance: Principal;
  manager: Principal;
}

export interface EmployeeDocumentsWorld {
  testDb: TestDatabase;
  appPool: ReturnType<typeof createDb>['pool'];
  /** bos_system pool: signed-link redemption looks up the version's tenant without row-level security. */
  systemPool: ReturnType<typeof createDb>['pool'];
  db: Db;
  scope: TxScope;
  idpOrgId: string;
  users: WorldUsers;
  employees: WorldEmployees;
  types: WorldTypes;
  principals: WorldPrincipals;
  roleCache: RoleCache;
  access: EmployeeDocumentAccess;
  policy: EmployeeDocumentOwnerPolicy;
  documents: DocumentsService;
  storage: DiskStorageAdapter;
  storageRoot: string;
  /** Runs `fn` in a request store with `p` bound, as the middleware and the tenancy interceptor do. */
  inRequest<T>(p: Principal, fn: () => T): T;
}

class MemoryStore implements LinkStore {
  private readonly keys = new Set<string>();
  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

/** A principal built by hand for a request: the VPN checks read `grants`, not the role rows. */
function principalFor(
  world: Pick<EmployeeDocumentsWorld, 'scope' | 'idpOrgId'>,
  userId: string,
  grants: Partial<Record<Permission, AccessScope>>,
): Principal {
  return {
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
    grants: new Map(Object.entries(grants)) as Map<Permission, AccessScope>,
  };
}

/** AuthzService.assert: `can()` on the bound principal, with the same 403 body. */
const authz = {
  assert(action: Permission, ref?: Parameters<typeof can>[2]): void {
    const decision = can(currentPrincipal(), action, ref);
    if (!decision.allowed) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: decision.reason,
      });
    }
  },
};

/** The queue is never used with the scan off; the constructor still needs one. */
const queue = { add: () => Promise.resolve({}) } as unknown as Queue;
const audit: AuditPort = { record: () => Promise.resolve(undefined) };

async function addEmployee(
  world: Pick<EmployeeDocumentsWorld, 'db' | 'scope'>,
  userId: string | null,
  legalName: string,
): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  return withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        employeeNo: `T-${suffix}`,
        legalName,
        employmentType: 'permanent',
        status: 'active',
        userId,
      })
      .returning({ id: employees.id });
    return row!.id;
  });
}

/** An employee row for one fixture user; the lifecycle worker reuses it when it builds the service tests. */
export async function addEmployeeRow(
  world: Pick<EmployeeDocumentsWorld, 'db' | 'scope'>,
  opts: { userId: string | null; legalName: string },
): Promise<string> {
  return addEmployee(world, opts.userId, opts.legalName);
}

async function addDocumentType(
  world: Pick<EmployeeDocumentsWorld, 'db' | 'scope'>,
  values: {
    name: string;
    defaultVisibility: EmployeeDocumentVisibility;
    tracksExpiry: boolean;
    retentionClass: 'employment_file' | 'medical' | 'identity';
  },
): Promise<string> {
  return withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employeeDocumentTypes)
      .values({
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        ...values,
      })
      .returning({ id: employeeDocumentTypes.id });
    return row!.id;
  });
}

/**
 * Seeds the live role rows the access service reads. H07's grants ship to no role yet (card A-11); these rows
 * stand in for the demo grants (X-U08) so the live-grant path is exercised. `sales` is only a carrier role for
 * the employee's own read, because ROLE_KEYS has no employee key.
 */
async function seedRoleGrants(world: Pick<EmployeeDocumentsWorld, 'db' | 'scope'>): Promise<void> {
  const tenantId = world.scope.tenantId;
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx.insert(rolePermissions).values([
      { tenantId, roleKey: 'hr', permission: 'employee.document.read', scope: 'all' },
      { tenantId, roleKey: 'hr', permission: 'employee.document.restricted.read', scope: 'all' },
      { tenantId, roleKey: 'hr', permission: 'employee.document.write', scope: 'all' },
      { tenantId, roleKey: 'sales', permission: 'employee.document.read', scope: 'own' },
      { tenantId, roleKey: 'management', permission: 'employee.document.read', scope: 'own' },
      { tenantId, roleKey: 'finance', permission: 'employee.document.read', scope: 'own' },
      // Carrier roles for the issued-token lifecycle checks: each gets its own row, so one test can revoke one
      // grant without touching another test's reader.
      { tenantId, roleKey: 'marketing', permission: 'employee.document.read', scope: 'own' },
      {
        tenantId,
        roleKey: 'operations_officer',
        permission: 'employee.document.read',
        scope: 'own',
      },
      { tenantId, roleKey: 'warehouse', permission: 'employee.document.read', scope: 'own' },
    ]);
  });
}

export async function createEmployeeDocumentsWorld(
  drizzle: Drizzle,
): Promise<EmployeeDocumentsWorld> {
  const testDb = await createTestDatabase();
  const { pool: appPool } = createDb(testDb.appUrl, { max: 8 });
  const { pool: systemPool } = createDb(testDb.systemUrl, { max: 1 });
  const db = drizzle({ client: tenantScopedPool(appPool) as never });
  const systemDb = drizzle({ client: systemPool as never });
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };

  const hrUserId = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['hr'] }))
    .userId;
  const selfUserId = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['sales'] }))
    .userId;
  const otherUserId = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['sales'] }))
    .userId;
  const financeUserId = (
    await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['finance'] })
  ).userId;
  const managerUserId = (
    await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['management'] })
  ).userId;

  const selfEmployeeId = await addEmployee({ db, scope }, selfUserId, 'Anita Break');
  const otherEmployeeId = await addEmployee({ db, scope }, otherUserId, 'Bikash Rai');

  await seedRoleGrants({ db, scope });

  const contract = await addDocumentType(
    { db, scope },
    {
      name: 'Contract',
      defaultVisibility: 'shared_with_employee',
      tracksExpiry: true,
      retentionClass: 'employment_file',
    },
  );
  const medical = await addDocumentType(
    { db, scope },
    {
      name: 'Medical certificate',
      defaultVisibility: 'hr_only',
      tracksExpiry: false,
      retentionClass: 'medical',
    },
  );

  const storageRoot = await mkdtemp(join(tmpdir(), `bos-employee-documents-${randomUUID()}-`));
  const storage = new DiskStorageAdapter(storageRoot);
  const roleCache = new RoleCache(db);
  const access = new EmployeeDocumentAccess(db, roleCache);
  const policy = new EmployeeDocumentOwnerPolicy(db, access);
  const documents = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
    queue,
    authz,
    audit,
    'off',
    systemDb,
  );
  documents.registerOwner(policy);

  const scopeForPrincipal = { scope, idpOrgId };
  const world: EmployeeDocumentsWorld = {
    testDb,
    appPool,
    systemPool,
    db,
    scope,
    idpOrgId,
    users: { hrUserId, selfUserId, otherUserId, financeUserId, managerUserId },
    employees: { selfEmployeeId, otherEmployeeId },
    types: { contract, medical },
    principals: {
      hr: principalFor(scopeForPrincipal, hrUserId, {
        'employee.document.read': 'all',
        'employee.document.restricted.read': 'all',
        'employee.document.write': 'all',
        'employee.read': 'all',
      }),
      self: principalFor(scopeForPrincipal, selfUserId, { 'employee.document.read': 'own' }),
      other: principalFor(scopeForPrincipal, otherUserId, { 'employee.document.read': 'own' }),
      finance: principalFor(scopeForPrincipal, financeUserId, {
        'employee.document.read': 'own',
        'documents.read': 'all',
      }),
      manager: principalFor(scopeForPrincipal, managerUserId, {
        'employee.document.read': 'own',
        'employee.read': 'own',
      }),
    },
    roleCache,
    access,
    policy,
    documents,
    storage,
    storageRoot,
    inRequest<T>(p: Principal, fn: () => T): T {
      return runWithRequestStore(ACTOR, () => {
        bindIdentity({
          tenantId: p.tenantId,
          organizationId: p.organizationId,
          orgKind: p.orgKind,
          partyId: p.partyId,
          idpOrgId: p.idpOrgId,
          userId: p.zitadelUserId,
          roles: p.roles,
          departmentId: p.departmentId,
          tokenExp: Math.floor(Date.now() / 1000) + 300,
        });
        bindPrincipal(p);
        return fn();
      });
    },
  };
  return world;
}

export async function closeEmployeeDocumentsWorld(
  world: EmployeeDocumentsWorld | undefined,
): Promise<void> {
  await world?.systemPool.end();
  await world?.appPool.end();
  await world?.testDb.drop();
  if (world !== undefined) await rm(world.storageRoot, { recursive: true, force: true });
}

export interface EmployeeDocumentFixture {
  id: string;
  employeeId: string;
  documentId: string;
  versionId: string;
}

export const EMPLOYEE_DOCUMENT_PDF = (): Buffer =>
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

/**
 * A stored employee document with a clean file, written as the database sees it (the module's create service is
 * added by the lifecycle worker). The kernel rows are inserted first, the bytes are received as HR through the
 * real DocumentsService with the scan off, and a `removed` fixture is then marked removed.
 */ export async function addEmployeeDocument(
  world: EmployeeDocumentsWorld,
  opts: {
    employeeId?: string;
    docTypeId?: string;
    visibility?: EmployeeDocumentVisibility;
    filename?: string;
    removed?: boolean;
    bytes?: Buffer;
  } = {},
): Promise<EmployeeDocumentFixture> {
  const employeeId = opts.employeeId ?? world.employees.selfEmployeeId;
  const docTypeId = opts.docTypeId ?? world.types.contract;
  const visibility = opts.visibility ?? 'shared_with_employee';
  const bytes = opts.bytes ?? EMPLOYEE_DOCUMENT_PDF();
  const id = randomUUID();
  const documentId = randomUUID();
  const versionId = randomUUID();
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx.insert(documentsTable).values({
      id: documentId,
      tenantId: world.scope.tenantId,
      organizationId: world.scope.organizationId,
      ownerType: EMPLOYEE_DOCUMENT_OWNER_TYPE,
      ownerId: id,
      createdBy: world.users.hrUserId,
    });
    await tx.insert(documentVersions).values({
      id: versionId,
      tenantId: world.scope.tenantId,
      organizationId: world.scope.organizationId,
      documentId,
      version: 1,
      filename: opts.filename ?? 'contract.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: bytes.length,
      storageKey: `${world.scope.tenantId}/${versionId}`,
      status: 'awaiting_content',
      uploadedBy: world.users.hrUserId,
    });
    await tx.insert(employeeDocuments).values({
      id,
      tenantId: world.scope.tenantId,
      organizationId: world.scope.organizationId,
      employeeId,
      documentId,
      docTypeId,
      visibility,
      addedBy: world.users.hrUserId,
    });
  });
  await world.inRequest(world.principals.hr, () =>
    world.documents.receiveContent(versionId, Readable.from(bytes), bytes.length, { documentId }),
  );
  if (opts.removed === true) {
    await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      await tx
        .update(employeeDocuments)
        .set({ status: 'removed', removedAt: new Date(), updatedAt: new Date() })
        .where(scoped(world.scope).where(employeeDocuments, eq(employeeDocuments.id, id)));
    });
  }
  return { id, employeeId, documentId, versionId };
}

/** A live user, membership and role rows of `roleKeys`, for the fail-closed cases of the access service. */
export async function addStaffUser(
  world: EmployeeDocumentsWorld,
  roleKeys: readonly RoleKey[],
): Promise<string> {
  const { userId } = await createStaffUser(world.appPool, {
    ...world.scope,
    idpOrgId: world.idpOrgId,
    roleKeys,
  });
  return userId;
}

/** Marks a user inactive (an admin deactivation), so the live-grant path must stop seeing them. */
export async function deactivateUser(world: EmployeeDocumentsWorld, userId: string): Promise<void> {
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx.update(usersTable).set({ status: 'inactive' }).where(eq(usersTable.id, userId));
  });
}

/** Removes a user's membership in the world's entity. */
export async function removeMembership(
  world: EmployeeDocumentsWorld,
  userId: string,
): Promise<void> {
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx
      .delete(userEntities)
      .where(
        and(
          eq(userEntities.tenantId, world.scope.tenantId),
          eq(userEntities.organizationId, world.scope.organizationId),
          eq(userEntities.userId, userId),
        ),
      );
  });
}
