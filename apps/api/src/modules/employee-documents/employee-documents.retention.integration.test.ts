// Integration test of the employee-document file retention handler (P7 unit H07, tests H1 to H3 plus the security
// cases of the 12 December 2026 correction): the stored bytes of an employee who left strictly before the cut-off are
// deleted for every document status, and a kernel pointer that is not the row's reciprocal owner refuses the run
// before any file is touched. Real: Postgres (one database copy per file), the real DocumentsService over a temporary
// DiskStorageAdapter with the scan off, the real owner policy and storage; the version verdict is the one the service
// writes when the deployment runs with the scan off (DOCUMENTS_SCAN_MODE). Needs Docker. Run:
// pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-documents.retention.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Readable } from 'node:stream';

import {
  createStaffUser,
  createTenantWithEntity,
  documentVersions,
  documents as documentsTable,
  employeeDocuments,
  employeeDocumentTypes,
  employees,
} from '@bos/db';
import { and, count, eq, isNotNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EMPLOYEE_DOCUMENT_OWNER_TYPE } from './employee-document.policy';
import { EmployeeDocumentsRetentionHandler } from './employee-documents.retention';
import {
  addEmployeeDocument,
  addEmployeeRow,
  closeEmployeeDocumentsWorld,
  createEmployeeDocumentsWorld,
  EMPLOYEE_DOCUMENT_PDF,
  type EmployeeDocumentFixture,
  type EmployeeDocumentsWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const CUT_OFF = '2025-02-01';

let world: EmployeeDocumentsWorld;
let handler: EmployeeDocumentsRetentionHandler;

beforeAll(async () => {
  world = await createEmployeeDocumentsWorld(drizzle);
  handler = new EmployeeDocumentsRetentionHandler(world.documents);
});

afterAll(async () => {
  await closeEmployeeDocumentsWorld(world);
});

const purge = (cutOff = CUT_OFF): Promise<number> =>
  withTx(world.db, world.scope, systemActor('people.retention'), (tx) =>
    handler.purge(tx, world.scope, cutOff),
  );

interface RowState {
  id: string;
  documentId: string;
  bytesPurgedAt: Date | null;
  version: number;
}

async function rowOf(id: string, scope: TxScope = world.scope): Promise<RowState> {
  return withTx(world.db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .select({
        id: employeeDocuments.id,
        documentId: employeeDocuments.documentId,
        bytesPurgedAt: employeeDocuments.bytesPurgedAt,
        version: employeeDocuments.version,
      })
      .from(employeeDocuments)
      .where(
        and(
          eq(employeeDocuments.tenantId, scope.tenantId),
          eq(employeeDocuments.organizationId, scope.organizationId),
          eq(employeeDocuments.id, id),
        ),
      );
    return row!;
  });
}

async function kernelOf(
  documentId: string,
  scope: TxScope = world.scope,
): Promise<{ ownerType: string; ownerId: string; removedAt: Date | null }> {
  return withTx(world.db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .select({
        ownerType: documentsTable.ownerType,
        ownerId: documentsTable.ownerId,
        removedAt: documentsTable.removedAt,
      })
      .from(documentsTable)
      .where(
        and(
          eq(documentsTable.tenantId, scope.tenantId),
          eq(documentsTable.organizationId, scope.organizationId),
          eq(documentsTable.id, documentId),
        ),
      );
    return row!;
  });
}

async function setExited(employeeId: string, exitDate: string): Promise<void> {
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx
      .update(employees)
      .set({ status: 'exited', exitDate, exitReason: 'resigned' })
      .where(
        and(
          eq(employees.tenantId, world.scope.tenantId),
          eq(employees.organizationId, world.scope.organizationId),
          eq(employees.id, employeeId),
        ),
      );
  });
}

async function setSuperseded(id: string): Promise<void> {
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx
      .update(employeeDocuments)
      .set({ status: 'superseded', updatedAt: new Date() })
      .where(
        and(
          eq(employeeDocuments.tenantId, world.scope.tenantId),
          eq(employeeDocuments.organizationId, world.scope.organizationId),
          eq(employeeDocuments.id, id),
        ),
      );
  });
}

async function repoint(ownerId: string, documentId: string): Promise<void> {
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx
      .update(employeeDocuments)
      .set({ documentId, updatedAt: new Date() })
      .where(
        and(
          eq(employeeDocuments.tenantId, world.scope.tenantId),
          eq(employeeDocuments.organizationId, world.scope.organizationId),
          eq(employeeDocuments.id, ownerId),
        ),
      );
  });
}

async function setCurrentVersion(documentId: string, versionId: string | null): Promise<void> {
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx
      .update(documentsTable)
      .set({ currentVersionId: versionId })
      .where(
        and(
          eq(documentsTable.tenantId, world.scope.tenantId),
          eq(documentsTable.organizationId, world.scope.organizationId),
          eq(documentsTable.id, documentId),
        ),
      );
  });
}

const storageKeyOf = (doc: EmployeeDocumentFixture): string =>
  `${world.scope.tenantId}/${doc.versionId}`;

/** True when a clean file is still stored under `key`; the stream is closed at once. */
async function isStored(key: string): Promise<boolean> {
  try {
    const stream = await world.storage.openClean(key);
    stream.destroy();
    return true;
  } catch {
    return false;
  }
}

/** Writes the bytes straight to the adapter as an upload would (quarantine, then clean for a clean verdict). */
async function writeStored(
  scope: TxScope,
  storageKey: string,
  status: 'clean' | 'quarantined',
): Promise<void> {
  const stageKey = `${scope.tenantId}/${randomUUID()}/${randomUUID()}`;
  const bytes = EMPLOYEE_DOCUMENT_PDF();
  await world.storage.reserveStaging(stageKey);
  await world.storage.writeStaging(stageKey, Readable.from(bytes), bytes.length);
  await world.storage.commitStaging(stageKey, storageKey);
  if (status === 'clean') await world.storage.promote(storageKey);
}

interface KernelDocument {
  documentId: string;
  versionId: string;
  storageKey: string;
}

/** A kernel document and its one version, without the H07 row (the cases that tamper with the pointer need it). */
async function addKernelDocument(
  scope: TxScope,
  opts: {
    ownerId: string;
    addedBy: string;
    ownerType?: string;
    status?: 'clean' | 'quarantined';
    withFile?: boolean;
  },
): Promise<KernelDocument> {
  const status = opts.status ?? 'clean';
  const documentId = randomUUID();
  const versionId = randomUUID();
  const storageKey = `${scope.tenantId}/${versionId}`;
  if (opts.withFile === true) await writeStored(scope, storageKey, status);
  await withTx(world.db, scope, systemActor('test'), async (tx) => {
    await tx.insert(documentsTable).values({
      id: documentId,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerType: opts.ownerType ?? EMPLOYEE_DOCUMENT_OWNER_TYPE,
      ownerId: opts.ownerId,
      createdBy: opts.addedBy,
    });
    await tx.insert(documentVersions).values({
      id: versionId,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      documentId,
      version: 1,
      filename: 'retention.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: EMPLOYEE_DOCUMENT_PDF().length,
      storageKey,
      status,
      uploadedBy: opts.addedBy,
    });
    if (status === 'clean') {
      await tx
        .update(documentsTable)
        .set({ currentVersionId: versionId })
        .where(eq(documentsTable.id, documentId));
    }
  });
  return { documentId, versionId, storageKey };
}

interface RawDocument extends KernelDocument {
  id: string;
}

/** An H07 row and its reciprocal kernel document, written as the database sees them. */
async function addRawDocument(
  scope: TxScope,
  opts: {
    employeeId: string;
    docTypeId: string;
    addedBy: string;
    status?: 'clean' | 'quarantined';
    withFile?: boolean;
  },
): Promise<RawDocument> {
  const id = randomUUID();
  const doc = await addKernelDocument(scope, {
    ownerId: id,
    addedBy: opts.addedBy,
    ...(opts.status === undefined ? {} : { status: opts.status }),
    ...(opts.withFile === undefined ? {} : { withFile: opts.withFile }),
  });
  await withTx(world.db, scope, systemActor('test'), async (tx) => {
    await tx.insert(employeeDocuments).values({
      id,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      employeeId: opts.employeeId,
      documentId: doc.documentId,
      docTypeId: opts.docTypeId,
      visibility: 'shared_with_employee',
      addedBy: opts.addedBy,
    });
  });
  return { id, ...doc };
}

async function addDocumentType(scope: TxScope): Promise<string> {
  return withTx(world.db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employeeDocumentTypes)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        name: `Retention type ${randomUUID()}`,
        defaultVisibility: 'shared_with_employee',
        tracksExpiry: false,
        retentionClass: 'employment_file',
      })
      .returning({ id: employeeDocumentTypes.id });
    return row!.id;
  });
}

async function addExitedEmployee(
  scope: TxScope,
  legalName: string,
  exitDate: string,
): Promise<string> {
  return withTx(world.db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo: `T-${randomUUID().slice(0, 8)}`,
        legalName,
        employmentType: 'permanent',
        status: 'exited',
        exitDate,
        exitReason: 'resigned',
      })
      .returning({ id: employees.id });
    return row!.id;
  });
}

/** 501 kernel documents without versions, for the 500-row batch bound. */
async function addBatchDocuments(employeeId: string, size: number): Promise<void> {
  const rows = Array.from({ length: size }, () => ({
    id: randomUUID(),
    documentId: randomUUID(),
  }));
  await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    await tx.insert(documentsTable).values(
      rows.map((row) => ({
        id: row.documentId,
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        ownerType: EMPLOYEE_DOCUMENT_OWNER_TYPE,
        ownerId: row.id,
        createdBy: world.users.hrUserId,
      })),
    );
    await tx.insert(employeeDocuments).values(
      rows.map((row) => ({
        id: row.id,
        tenantId: world.scope.tenantId,
        organizationId: world.scope.organizationId,
        employeeId,
        documentId: row.documentId,
        docTypeId: world.types.contract,
        visibility: 'shared_with_employee' as const,
        addedBy: world.users.hrUserId,
      })),
    );
  });
}

async function purgedCount(employeeId: string): Promise<number> {
  return withTx(world.db, world.scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .select({ n: count() })
      .from(employeeDocuments)
      .where(
        and(
          eq(employeeDocuments.tenantId, world.scope.tenantId),
          eq(employeeDocuments.organizationId, world.scope.organizationId),
          eq(employeeDocuments.employeeId, employeeId),
          isNotNull(employeeDocuments.bytesPurgedAt),
        ),
      );
    return row?.n ?? 0;
  });
}

async function newEmployee(legalName: string): Promise<string> {
  return addEmployeeRow(world, { userId: null, legalName });
}

describe('employee document byte purge', () => {
  it("H1 purges the bytes of an exited employee's documents after the cut-off", async () => {
    const employeeId = await newEmployee('Retention One');
    const shared = await addEmployeeDocument(world, { employeeId, filename: 'contract.pdf' });
    const removed = await addEmployeeDocument(world, {
      employeeId,
      filename: 'old-contract.pdf',
      removed: true,
    });
    await setExited(employeeId, '2025-01-10');

    await expect(purge()).resolves.toBe(2);

    for (const doc of [shared, removed]) {
      const row = await rowOf(doc.id);
      expect(row.bytesPurgedAt).not.toBeNull();
      expect(row.version).toBe(2);
      await expect(isStored(storageKeyOf(doc))).resolves.toBe(false);
    }
  });

  it('H2 leaves current staff and recent leavers alone', async () => {
    const active = await newEmployee('Still Employed');
    const activeDoc = await addEmployeeDocument(world, { employeeId: active });
    const recent = await newEmployee('Recent Leaver');
    const recentDoc = await addEmployeeDocument(world, { employeeId: recent });
    await setExited(recent, '2025-03-01');

    await expect(purge()).resolves.toBe(0);

    for (const doc of [activeDoc, recentDoc]) {
      expect((await rowOf(doc.id)).bytesPurgedAt).toBeNull();
      await expect(isStored(storageKeyOf(doc))).resolves.toBe(true);
    }
  });

  it('H3 a second run purges nothing', async () => {
    const employeeId = await newEmployee('Retention Twice');
    const doc = await addEmployeeDocument(world, { employeeId });
    await setExited(employeeId, '2025-01-10');

    await expect(purge()).resolves.toBe(1);
    await expect(purge()).resolves.toBe(0);
    const row = await rowOf(doc.id);
    expect(row.bytesPurgedAt).not.toBeNull();
    expect(row.version).toBe(2);
  });

  it('H4 an exit exactly on the cut-off is not due', async () => {
    const employeeId = await newEmployee('Cut-off Boundary');
    const doc = await addEmployeeDocument(world, { employeeId });
    await setExited(employeeId, CUT_OFF);

    await expect(purge()).resolves.toBe(0);

    const row = await rowOf(doc.id);
    expect(row.bytesPurgedAt).toBeNull();
    expect(row.version).toBe(1);
    await expect(isStored(storageKeyOf(doc))).resolves.toBe(true);
  });

  it("H5 another entity's due documents are not touched", async () => {
    const other = await createTenantWithEntity(world.appPool);
    const otherScope = { tenantId: other.tenantId, organizationId: other.organizationId };
    const { userId } = await createStaffUser(world.appPool, {
      ...otherScope,
      idpOrgId: other.idpOrgId,
    });
    const employeeId = await addExitedEmployee(otherScope, 'Foreign Leaver', '2025-01-10');
    const doc = await addRawDocument(otherScope, {
      employeeId,
      docTypeId: await addDocumentType(otherScope),
      addedBy: userId,
      withFile: true,
    });

    await expect(purge()).resolves.toBe(0);

    expect((await rowOf(doc.id, otherScope)).bytesPurgedAt).toBeNull();
    expect((await kernelOf(doc.documentId, otherScope)).removedAt).toBeNull();
    await expect(isStored(doc.storageKey)).resolves.toBe(true);
  });

  it('H6 a wrong owner pointer is refused without touching the stored bytes', async () => {
    const employeeId = await newEmployee('Wrong Owner');
    const moved = await addEmployeeDocument(world, { employeeId, filename: 'moved.pdf' });
    const other = await newEmployee('Pointer Target');
    const otherDoc = await addEmployeeDocument(world, { employeeId: other });
    const victim = await addKernelDocument(world.scope, {
      ownerId: otherDoc.id,
      addedBy: world.users.hrUserId,
      withFile: true,
    });
    await setExited(employeeId, '2025-01-10');
    await repoint(moved.id, victim.documentId);

    await expect(purge()).rejects.toThrow(/not the reciprocal owner/);

    expect((await rowOf(moved.id)).bytesPurgedAt).toBeNull();
    expect((await kernelOf(victim.documentId)).removedAt).toBeNull();
    await expect(isStored(victim.storageKey)).resolves.toBe(true);
    await expect(isStored(storageKeyOf(moved))).resolves.toBe(true);

    const repaired = await addKernelDocument(world.scope, {
      ownerId: moved.id,
      addedBy: world.users.hrUserId,
    });
    await repoint(moved.id, repaired.documentId);
    await expect(purge()).resolves.toBe(1);
  });

  it('H7 a foreign owner type is refused without touching the stored bytes', async () => {
    const employeeId = await newEmployee('Wrong Type');
    const moved = await addEmployeeDocument(world, { employeeId, filename: 'moved.pdf' });
    const victim = await addKernelDocument(world.scope, {
      ownerType: 'test_memo',
      ownerId: moved.id,
      addedBy: world.users.hrUserId,
      withFile: true,
    });
    await setExited(employeeId, '2025-01-10');
    await repoint(moved.id, victim.documentId);

    await expect(purge()).rejects.toThrow(/not the reciprocal owner/);

    expect((await rowOf(moved.id)).bytesPurgedAt).toBeNull();
    await expect(isStored(victim.storageKey)).resolves.toBe(true);

    const repaired = await addKernelDocument(world.scope, {
      ownerId: moved.id,
      addedBy: world.users.hrUserId,
    });
    await repoint(moved.id, repaired.documentId);
    await expect(purge()).resolves.toBe(1);
  });

  it('H8 a current version of another document is refused', async () => {
    const employeeId = await newEmployee('Wrong Version');
    const doc = await addEmployeeDocument(world, { employeeId, filename: 'own.pdf' });
    const other = await newEmployee('Version Target');
    const otherDoc = await addEmployeeDocument(world, { employeeId: other });
    await setExited(employeeId, '2025-01-10');
    await setCurrentVersion(doc.documentId, otherDoc.versionId);

    await expect(purge()).rejects.toThrow(/not the reciprocal owner/);

    expect((await rowOf(doc.id)).bytesPurgedAt).toBeNull();
    await expect(isStored(storageKeyOf(doc))).resolves.toBe(true);
    await expect(isStored(storageKeyOf(otherDoc))).resolves.toBe(true);

    await setCurrentVersion(doc.documentId, doc.versionId);
    await expect(purge()).resolves.toBe(1);
  });

  it('H9 a document with only quarantined bytes is marked purged and returns nothing to delete', async () => {
    const employeeId = await newEmployee('Quarantined Only');
    const doc = await addRawDocument(world.scope, {
      employeeId,
      docTypeId: world.types.medical,
      addedBy: world.users.hrUserId,
      status: 'quarantined',
      withFile: true,
    });
    await setExited(employeeId, '2025-01-10');

    await expect(purge()).resolves.toBe(1);

    const row = await rowOf(doc.id);
    expect(row.bytesPurgedAt).not.toBeNull();
    expect(row.version).toBe(2);
    expect(existsSync(world.storage.quarantinePath(doc.storageKey))).toBe(false);
    await expect(isStored(doc.storageKey)).resolves.toBe(false);
  });

  it('H10 a purge rolled back after its delete is completed by the retry', async () => {
    const employeeId = await newEmployee('Rolled Back');
    const doc = await addEmployeeDocument(world, { employeeId });
    await setExited(employeeId, '2025-01-10');

    await expect(
      withTx(world.db, world.scope, systemActor('people.retention'), async (tx) => {
        await handler.purge(tx, world.scope, CUT_OFF);
        throw new Error('a later handler failed');
      }),
    ).rejects.toThrow('a later handler failed');

    await expect(isStored(storageKeyOf(doc))).resolves.toBe(false);
    const rolledBack = await rowOf(doc.id);
    expect(rolledBack.bytesPurgedAt).toBeNull();
    expect(rolledBack.version).toBe(1);

    await expect(purge()).resolves.toBe(1);

    const done = await rowOf(doc.id);
    expect(done.bytesPurgedAt).not.toBeNull();
    expect(done.version).toBe(2);
    await expect(isStored(storageKeyOf(doc))).resolves.toBe(false);
    await expect(purge()).resolves.toBe(0);
  });

  it('H11 more than 500 due rows finish on the following runs', async () => {
    const employeeId = await newEmployee('Batch Leaver');
    await setExited(employeeId, '2025-01-10');
    await addBatchDocuments(employeeId, 501);

    await expect(purge()).resolves.toBe(500);
    await expect(purgedCount(employeeId)).resolves.toBe(500);
    await expect(purge()).resolves.toBe(1);
    await expect(purgedCount(employeeId)).resolves.toBe(501);
    await expect(purge()).resolves.toBe(0);
  });

  it('H12 a superseded HR-only document of another retention class is purged too', async () => {
    const employeeId = await newEmployee('Superseded File');
    const doc = await addEmployeeDocument(world, {
      employeeId,
      docTypeId: world.types.medical,
      visibility: 'hr_only',
      filename: 'medical.pdf',
    });
    await setSuperseded(doc.id);
    await setExited(employeeId, '2025-01-10');

    await expect(purge()).resolves.toBe(1);

    const row = await rowOf(doc.id);
    expect(row.bytesPurgedAt).not.toBeNull();
    expect(row.version).toBe(2);
    await expect(isStored(storageKeyOf(doc))).resolves.toBe(false);
  });
});
