// Integration test of the employee document lifecycle (P7 unit H07, tests V1 to V8) with the 12 December 2026
// security corrections: adding, editing and removing a document of one employee, the read/write split, the
// restricted grant, the atomic upload reservation, and the tile count. Real Postgres (migrations and bos_app row
// level security), the real EmployeesService and its services, the real DocumentsService over a temporary disk and
// the real owner policy; faked: nothing.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-documents.service.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import type { AccessScope, Permission } from '@bos/contracts';
import {
  documents as documentsTable,
  documentVersions,
  employeeDocuments,
  employeeDocumentTypes,
  employees,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { READ_ONLY, requestTx, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EmployeesCaller } from '../employees/employees.caller';
import { EmployeesService } from '../employees/employees.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { StructureReadService } from '../employees/structure/structure-read.service';
import { EmployeeDocumentsCaller } from './employee-documents.caller';
import { EMPLOYEE_DOCUMENT_OWNER_TYPE } from './employee-document.policy';
import { EmployeeDocumentsService } from './employee-documents.service';
import {
  addEmployeeRow,
  addStaffUser,
  closeEmployeeDocumentsWorld,
  createEmployeeDocumentsWorld,
  EMPLOYEE_DOCUMENT_PDF,
  type EmployeeDocumentsWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: EmployeeDocumentsWorld;
let service: EmployeeDocumentsService;

beforeAll(async () => {
  world = await createEmployeeDocumentsWorld(drizzle);
  // The real dependency chain of the module (EmployeesService needs its caller, the audit log and the structure
  // reads); nothing is stubbed, so the employee lookups run exactly as they do on the route.
  const employeesCaller = new EmployeesCaller();
  const employees = new EmployeesService(
    world.db,
    employeesCaller,
    new AuditService(world.db),
    new StructureReadService(world.db, employeesCaller, new ReportingLineService()),
  );
  service = new EmployeeDocumentsService(
    world.db,
    new EmployeeDocumentsCaller(),
    employees,
    world.documents,
    world.policy,
  );
});

afterAll(async () => {
  await closeEmployeeDocumentsWorld(world);
});

/** A principal built for one request: the authz checks read `grants`, not the role rows. */
function principalWith(
  userId: string,
  grants: Partial<Record<Permission, AccessScope>>,
  scope: TxScope = world.scope,
): Principal {
  return {
    userId,
    zitadelUserId: `zitadel-${userId}`,
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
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

/** The status and `code` of a refused call. */
async function refusal(
  run: () => Promise<unknown>,
): Promise<{ status: number | undefined; code: string | undefined }> {
  try {
    await run();
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
    return { status: e.getStatus?.(), code: e.getResponse?.().code };
  }
  throw new Error('expected a refusal');
}

/** A fresh employee row, optionally with a login, so each test's documents stand alone. */
function newEmployee(legalName: string, userId: string | null = null): Promise<string> {
  return addEmployeeRow(world, { userId, legalName });
}

/** A second legal entity of the same tenant: the foreign entity a caller must not reach. */
async function secondEntity(tenantId: string): Promise<TxScope> {
  const id = randomUUID();
  await withTx(world.db, { tenantId, organizationId: id }, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
    );
  });
  return { tenantId, organizationId: id };
}

async function addType(name: string, status: 'active' | 'retired' = 'active'): Promise<string> {
  return withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employeeDocumentTypes)
      .values({
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        name,
        defaultVisibility: 'shared_with_employee',
        tracksExpiry: true,
        retentionClass: 'employment_file',
        status,
      })
      .returning({ id: employeeDocumentTypes.id });
    return row!.id;
  });
}

interface AddedFile {
  id: string;
  documentId: string;
  versionId: string;
}

/** One clean file through the real create and receive flow, as HR. */
async function addCleanFile(opts: {
  employeeId: string;
  docTypeId?: string;
  visibility?: 'shared_with_employee' | 'hr_only';
  expiresOn?: string;
}): Promise<AddedFile> {
  const bytes = EMPLOYEE_DOCUMENT_PDF();
  const created = await world.inRequest(world.principals.hr, () =>
    service.create(opts.employeeId, {
      docTypeId: opts.docTypeId ?? world.types.contract,
      ...(opts.visibility === undefined ? {} : { visibility: opts.visibility }),
      ...(opts.expiresOn === undefined ? {} : { expiresOn: opts.expiresOn }),
      filename: 'contract.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: bytes.length,
    }),
  );
  await world.inRequest(world.principals.hr, () =>
    world.documents.receiveContent(created.versionId, Readable.from(bytes), bytes.length, {
      documentId: created.document.documentId,
    }),
  );
  return {
    id: created.document.id,
    documentId: created.document.documentId,
    versionId: created.versionId,
  };
}

/** The tenant's counts of the two tables and the kernel documents, for the no-write cases. */
async function counts(): Promise<{ kernel: number; versions: number; rows: number }> {
  return withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    const [kernel] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(documentsTable)
      .where(eq(documentsTable.ownerType, EMPLOYEE_DOCUMENT_OWNER_TYPE));
    const [versions] = await tx.select({ n: sql<number>`count(*)::int` }).from(documentVersions);
    const [rows] = await tx.select({ n: sql<number>`count(*)::int` }).from(employeeDocuments);
    return { kernel: kernel?.n ?? 0, versions: versions?.n ?? 0, rows: rows?.n ?? 0 };
  });
}

describe('adding, editing and removing employee documents', () => {
  it('V1 adding a document writes the row and reserves the kernel file', async () => {
    const employeeId = await newEmployee('V1 Employee');
    const created = await world.inRequest(world.principals.hr, () =>
      service.create(employeeId, {
        docTypeId: world.types.contract,
        filename: 'contract.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 20,
      }),
    );

    // The type's default visibility applies when the body names none.
    expect(created.document).toMatchObject({
      employeeId,
      visibility: 'shared_with_employee',
      status: 'active',
      scanStatus: 'awaiting_content',
      versionId: created.versionId,
    });
    expect(created.uploadPath).toBe(
      `/v1/documents/${created.document.documentId}/versions/${created.versionId}/content`,
    );

    const stored = await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      const [row] = await tx
        .select({
          employeeId: employeeDocuments.employeeId,
          documentId: employeeDocuments.documentId,
          visibility: employeeDocuments.visibility,
        })
        .from(employeeDocuments)
        .where(eq(employeeDocuments.id, created.document.id));
      const [kernel] = await tx
        .select({ ownerType: documentsTable.ownerType, ownerId: documentsTable.ownerId })
        .from(documentsTable)
        .where(eq(documentsTable.id, created.document.documentId));
      return { row, kernel };
    });
    expect(stored.row).toEqual({
      employeeId,
      documentId: created.document.documentId,
      visibility: 'shared_with_employee',
    });
    expect(stored.kernel).toEqual({
      ownerType: EMPLOYEE_DOCUMENT_OWNER_TYPE,
      ownerId: created.document.id,
    });
  });

  it('V2 a retired type is refused, with no row and no kernel document', async () => {
    const employeeId = await newEmployee('V2 Employee');
    const retired = await addType('Retired type', 'retired');
    const before = await counts();

    expect(
      await refusal(() =>
        world.inRequest(world.principals.hr, () =>
          service.create(employeeId, {
            docTypeId: retired,
            filename: 'retired.pdf',
            declaredMime: 'application/pdf',
            sizeBytes: 20,
          }),
        ),
      ),
    ).toEqual({ status: 409, code: 'document_type_retired' });

    expect(await counts()).toEqual(before);
  });

  it('V3 an HR-only file needs the restricted grant, and a refusal writes nothing', async () => {
    const employeeId = await newEmployee('V3 Employee');
    const writer = principalWith(world.users.hrUserId, {
      'employee.document.read': 'all',
      'employee.document.write': 'all',
    });
    const before = await counts();

    expect(
      await refusal(() =>
        world.inRequest(writer, () =>
          service.create(employeeId, {
            docTypeId: world.types.medical,
            visibility: 'hr_only',
            filename: 'medical.pdf',
            declaredMime: 'application/pdf',
            sizeBytes: 20,
          }),
        ),
      ),
    ).toEqual({ status: 403, code: 'forbidden' });

    expect(await counts()).toEqual(before);
  });

  it('V4 the list hides HR-only files without the restricted grant', async () => {
    const anita = world.employees.selfEmployeeId;
    await addCleanFile({ employeeId: anita });
    await addCleanFile({
      employeeId: anita,
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });

    const mine = await world.inRequest(world.principals.self, () => service.list(anita));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ visibility: 'shared_with_employee', docTypeName: 'Contract' });

    const all = await world.inRequest(world.principals.hr, () => service.list(anita));
    expect(all.map((doc) => doc.visibility).sort()).toEqual(['hr_only', 'shared_with_employee']);
  });

  it('V5 another employee’s documents are not found', async () => {
    expect(
      await refusal(() =>
        world.inRequest(world.principals.self, () => service.list(world.employees.otherEmployeeId)),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
  });

  it('V6 a new expiry date clears the notice mark', async () => {
    const employeeId = await newEmployee('V6 Employee');
    const file = await addCleanFile({ employeeId, expiresOn: '2027-01-01' });
    await withTx(world.db, world.scope, systemActor('test'), (tx) =>
      tx
        .update(employeeDocuments)
        .set({ expiryNotifiedAt: new Date() })
        .where(eq(employeeDocuments.id, file.id)),
    );

    const saved = await world.inRequest(world.principals.hr, () =>
      service.update(employeeId, file.id, {
        expectedVersion: 1,
        document: { expiresOn: '2027-06-01' },
      }),
    );
    expect(saved).toMatchObject({ expiresOn: '2027-06-01', expiryNotifiedAt: null, version: 2 });

    // The same date again is no change, so an open form does not clear a notice it did not move.
    const unchanged = await world.inRequest(world.principals.hr, () =>
      service.update(employeeId, file.id, {
        expectedVersion: 2,
        document: { expiresOn: '2027-06-01' },
      }),
    );
    expect(unchanged.version).toBe(3);
  });

  it('V7 removing hides the file and keeps the stored bytes', async () => {
    const userId = await addStaffUser(world, ['sales']);
    const employeeId = await newEmployee('V7 Employee', userId);
    const owner = principalWith(userId, { 'employee.document.read': 'own' });
    const file = await addCleanFile({ employeeId });

    await expect(
      world.inRequest(owner, () => world.policy.resource(world.scope, file.id)),
    ).resolves.not.toBeNull();

    const removed = await world.inRequest(world.principals.hr, () =>
      service.remove(employeeId, file.id, { expectedVersion: 1 }),
    );
    expect(removed).toMatchObject({ status: 'removed', version: 2 });
    expect(removed.removedAt).not.toBeNull();

    const kernel = await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      const [doc] = await tx
        .select({ removedAt: documentsTable.removedAt })
        .from(documentsTable)
        .where(eq(documentsTable.id, file.documentId));
      return doc;
    });
    expect(kernel?.removedAt).not.toBeNull();
    await expect(
      world.inRequest(owner, () => world.policy.resource(world.scope, file.id)),
    ).resolves.toBeNull();

    // The bytes of a clean file stay until the retention run deletes them after the employee's exit.
    const stored = await world.storage.openClean(`${world.scope.tenantId}/${file.versionId}`);
    stored.destroy();
  });

  it('V8 a stale version is refused and rolls the kernel removal back', async () => {
    const employeeId = await newEmployee('V8 Employee');
    const file = await addCleanFile({ employeeId });

    expect(
      await refusal(() =>
        world.inRequest(world.principals.hr, () =>
          service.remove(employeeId, file.id, { expectedVersion: 9 }),
        ),
      ),
    ).toEqual({ status: 409, code: undefined });

    const after = await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      const [row] = await tx
        .select({ status: employeeDocuments.status })
        .from(employeeDocuments)
        .where(eq(employeeDocuments.id, file.id));
      const [doc] = await tx
        .select({ removedAt: documentsTable.removedAt })
        .from(documentsTable)
        .where(eq(documentsTable.id, file.documentId));
      return { row, doc };
    });
    expect(after.row?.status).toBe('active');
    expect(after.doc?.removedAt).toBeNull();
  });
});

describe('authority, ordering and atomicity', () => {
  it('an unreadable HR-only row is not found for a writer without the restricted grant', async () => {
    const employeeId = await newEmployee('Hidden Writer Employee');
    const file = await addCleanFile({
      employeeId,
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });
    const writer = principalWith(world.users.hrUserId, {
      'employee.document.read': 'all',
      'employee.document.write': 'all',
    });

    expect(
      await refusal(() =>
        world.inRequest(writer, () =>
          service.update(employeeId, file.id, {
            expectedVersion: 1,
            document: { visibility: 'shared_with_employee' },
          }),
        ),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
    expect(
      await refusal(() =>
        world.inRequest(writer, () => service.remove(employeeId, file.id, { expectedVersion: 1 })),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
  });

  it('a document of another employee is not found', async () => {
    const first = await newEmployee('First Owner');
    const second = await newEmployee('Second Owner');
    const file = await addCleanFile({ employeeId: second });

    expect(
      await refusal(() =>
        world.inRequest(world.principals.hr, () =>
          service.update(first, file.id, {
            expectedVersion: 1,
            document: { issuedOn: '2026-01-01' },
          }),
        ),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
    expect(
      await refusal(() =>
        world.inRequest(world.principals.hr, () =>
          service.remove(first, file.id, { expectedVersion: 1 }),
        ),
      ),
    ).toEqual({ status: 404, code: 'not_found' });

    const untouched = await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      const [row] = await tx
        .select({ version: employeeDocuments.version, issuedOn: employeeDocuments.issuedOn })
        .from(employeeDocuments)
        .where(eq(employeeDocuments.id, file.id));
      return row;
    });
    expect(untouched).toEqual({ version: 1, issuedOn: null });
  });

  it('a mismatched kernel pointer is not removed', async () => {
    const employeeId = await newEmployee('Mismatched Pointer Employee');
    const foreignDocumentId = randomUUID();
    const docId = randomUUID();
    await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      // A kernel document of another owner type that this row wrongly points at.
      await tx.insert(documentsTable).values({
        id: foreignDocumentId,
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        ownerType: 'test_memo',
        ownerId: randomUUID(),
        createdBy: world.users.hrUserId,
      });
      await tx.insert(employeeDocuments).values({
        id: docId,
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        employeeId,
        documentId: foreignDocumentId,
        docTypeId: world.types.contract,
        visibility: 'shared_with_employee',
        addedBy: world.users.hrUserId,
      });
    });

    expect(
      await refusal(() =>
        world.inRequest(world.principals.hr, () =>
          service.remove(employeeId, docId, { expectedVersion: 1 }),
        ),
      ),
    ).toEqual({ status: 404, code: 'not_found' });

    const untouched = await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      const [doc] = await tx
        .select({ removedAt: documentsTable.removedAt })
        .from(documentsTable)
        .where(eq(documentsTable.id, foreignDocumentId));
      const [row] = await tx
        .select({ status: employeeDocuments.status })
        .from(employeeDocuments)
        .where(eq(employeeDocuments.id, docId));
      return { doc, row };
    });
    expect(untouched.doc?.removedAt).toBeNull();
    expect(untouched.row?.status).toBe('active');
  });

  it('a foreign entity is refused before the body is validated', async () => {
    const foreign = await secondEntity(world.scope.tenantId);
    const employeeId = await newEmployee('Foreign Probe Employee');
    const outsider = principalWith(
      world.users.hrUserId,
      {
        'employee.document.read': 'all',
        'employee.document.write': 'all',
        'employee.document.restricted.read': 'all',
      },
      foreign,
    );

    // A valid id with an invalid body is a 404, not a 400, so the other entity cannot probe the record.
    expect(await refusal(() => world.inRequest(outsider, () => service.list(employeeId)))).toEqual({
      status: 404,
      code: 'not_found',
    });
    expect(
      await refusal(() =>
        world.inRequest(outsider, () => service.create(employeeId, { bogus: true })),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
    expect(
      await refusal(() =>
        world.inRequest(outsider, () =>
          service.update(employeeId, randomUUID(), { expectedVersion: 1, bogus: true }),
        ),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
    expect(
      await refusal(() =>
        world.inRequest(outsider, () =>
          service.remove(employeeId, randomUUID(), { expectedVersion: 'one' }),
        ),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
  });

  it('a stray date order rolls the kernel document back with the row', async () => {
    const employeeId = await newEmployee('Dates Employee');
    const before = await counts();

    expect(
      await refusal(() =>
        world.inRequest(world.principals.hr, () =>
          service.create(employeeId, {
            docTypeId: world.types.contract,
            issuedOn: '2026-05-01',
            expiresOn: '2026-01-01',
            filename: 'contract.pdf',
            declaredMime: 'application/pdf',
            sizeBytes: 20,
          }),
        ),
      ),
    ).toEqual({ status: 400, code: 'bad_request' });

    expect(await counts()).toEqual(before);
  });
});

describe('countShared', () => {
  it('counts the caller’s own shared files only, rechecking the employee row', async () => {
    const userId = await addStaffUser(world, ['sales']);
    const employeeId = await newEmployee('Tile Owner', userId);
    const owner = principalWith(userId, { 'employee.document.read': 'own' });
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    await addCleanFile({ employeeId, expiresOn: soon });
    await addCleanFile({ employeeId });
    await addCleanFile({ employeeId, visibility: 'hr_only', docTypeId: world.types.medical });

    const count = (p: Principal) =>
      world.inRequest(p, () => {
        const { actor } = requestTx();
        return withTx(
          world.db,
          world.scope,
          actor,
          (tx) => service.countShared(tx, world.scope, employeeId),
          READ_ONLY,
        );
      });

    expect(await count(owner)).toEqual({
      total: 2,
      expiringSoon: 1,
      today: kathmanduDateString(new Date()),
    });

    // Another login does not get this employee's count, even with the same employee id.
    expect(await count(world.principals.self)).toEqual({
      total: 0,
      expiringSoon: 0,
      today: kathmanduDateString(new Date()),
    });

    // An employee who has left stops counting at once.
    await withTx(world.db, world.scope, systemActor('test'), (tx) =>
      tx
        .update(employees)
        .set({
          status: 'exited',
          exitDate: '2026-01-01',
          exitReason: 'resigned',
          updatedAt: new Date(),
        })
        .where(eq(employees.id, employeeId)),
    );
    expect(await count(owner)).toEqual({
      total: 0,
      expiringSoon: 0,
      today: kathmanduDateString(new Date()),
    });
  });
});
