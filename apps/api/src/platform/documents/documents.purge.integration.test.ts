// DocumentsService.purgeBytes (P7 unit H05, tests B1 to B4): retention deletes the stored bytes of a document for
// good, keeps its rows and hash, marks it removed and records document.purged once; a second purge answers false.
// Real: Postgres (all migrations, queries through the no-RLS test role), the storage on a temp dir, the service's
// own create, receive and remove. Fakes: authz, audit, the scan queue. A version's verdict is written straight to the
// row, as documents.gate.integration.test.ts does.
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/platform/documents/documents.purge.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/db.module';
import { withTx, type Actor, type TxScope } from '../db/tx';
import { DocumentsService } from './documents.service';
import { SignedLinks, type LinkStore } from './signed-link';
import { DiskStorageAdapter, StoredFileNotFoundError } from './storage.adapter';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const USER = randomUUID();

const PDF = () => Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

class MemoryStore implements LinkStore {
  private readonly keys = new Set<string>();
  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let pool: Pool;
let db: Db;
let storageRoot: string;
let storage: DiskStorageAdapter;
let service: DocumentsService;
let scope: TxScope;
let otherScope: TxScope;
const actor: Actor = { kind: 'user', id: USER, correlationId: 'test-correlation' };

const authz = { assert: vi.fn() };
const audit = { record: vi.fn().mockResolvedValue(undefined) };
const queue = { add: vi.fn().mockResolvedValue({}) };

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: pool });

  const a = await createTenantWithEntity(pool);
  scope = { tenantId: a.tenantId, organizationId: a.organizationId };
  const b = await createTenantWithEntity(pool);
  otherScope = { tenantId: b.tenantId, organizationId: b.organizationId };

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-docs-purge-'));
  storage = new DiskStorageAdapter(storageRoot);
  service = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
    queue as unknown as Queue,
    authz,
    audit,
  );
  const resource = (s: TxScope) =>
    Promise.resolve({ tenantId: s.tenantId, organizationId: s.organizationId, ownerUserId: USER });
  service.registerOwner({ ownerType: 'open_memo', resource });
});

afterAll(async () => {
  await pool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

beforeEach(() => {
  audit.record.mockClear();
  queue.add.mockReset().mockResolvedValue({});
});

interface Uploaded {
  documentId: string;
  versionId: string;
  storageKey: string;
}

interface VersionRow {
  storage_key: string;
  status: string;
  sha256: string | null;
}

async function versionOf(versionId: string): Promise<VersionRow> {
  const { rows } = await pool.query<VersionRow>(
    'SELECT storage_key, status, sha256 FROM app.document_versions WHERE id = $1',
    [versionId],
  );
  return rows[0]!;
}

async function removedAt(documentId: string): Promise<Date | null> {
  const { rows } = await pool.query<{ removed_at: Date | null }>(
    'SELECT removed_at FROM app.documents WHERE id = $1',
    [documentId],
  );
  return rows[0]!.removed_at;
}

/** A memo attachment uploaded into quarantine, then given `status` the way a scan would. */
async function uploaded(status: 'quarantined' | 'clean'): Promise<Uploaded> {
  const created = await withTx(db, scope, actor, (tx) =>
    service.create(tx, {
      ownerType: 'open_memo',
      ownerId: randomUUID(),
      filename: 'memo.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: PDF().length,
    }),
  );
  await service.receiveContent(created.versionId, Readable.from(PDF()), PDF().length, {
    documentId: created.documentId,
    who: { scope, actor },
  });
  const { storage_key: storageKey } = await versionOf(created.versionId);
  if (status === 'clean') {
    await withTx(db, scope, actor, async (tx) => {
      await tx.execute(
        sql`UPDATE app.document_versions SET status = 'clean' WHERE id = ${created.versionId}`,
      );
      await tx.execute(
        sql`UPDATE app.documents SET current_version_id = ${created.versionId} WHERE id = ${created.documentId}`,
      );
    });
    await storage.promote(storageKey);
  }
  return { documentId: created.documentId, versionId: created.versionId, storageKey };
}

const purge = (documentId: string, where: TxScope = scope): Promise<boolean> =>
  withTx(db, where, actor, (tx) => service.purgeBytes(tx, where, documentId));

const purgedCalls = () =>
  audit.record.mock.calls.filter(([, e]) => (e as { action: string }).action === 'document.purged');

describe("purge a document's stored bytes", () => {
  it('B1 deletes the clean file of a document, keeps the rows and the hash, and marks it removed', async () => {
    const doc = await uploaded('clean');
    const before = await versionOf(doc.versionId);
    expect(before.sha256).not.toBeNull();
    expect(await removedAt(doc.documentId)).toBeNull();

    expect(await purge(doc.documentId)).toBe(true);

    await expect(storage.openClean(doc.storageKey)).rejects.toBeInstanceOf(StoredFileNotFoundError);
    const after = await versionOf(doc.versionId);
    expect(after).toEqual(before);
    expect(await removedAt(doc.documentId)).not.toBeNull();
  });

  it('B2 a second purge answers false', async () => {
    const doc = await uploaded('clean');
    expect(await purge(doc.documentId)).toBe(true);
    expect(await purge(doc.documentId)).toBe(false);
  });

  it('B3 records document.purged once', async () => {
    const doc = await uploaded('clean');
    await purge(doc.documentId);
    await purge(doc.documentId);
    const calls = purgedCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toMatchObject({
      action: 'document.purged',
      entityType: 'document',
      entityId: doc.documentId,
      meta: { versions: [{ id: doc.versionId, status: 'clean' }] },
    });
  });

  it('B4 purges an already removed document and a quarantined file', async () => {
    const removed = await uploaded('clean');
    await service.remove(removed.documentId, { who: { scope, actor } });
    expect(await removedAt(removed.documentId)).not.toBeNull();
    expect(await purge(removed.documentId)).toBe(true);
    await expect(storage.openClean(removed.storageKey)).rejects.toBeInstanceOf(
      StoredFileNotFoundError,
    );

    const quarantined = await uploaded('quarantined');
    expect(existsSync(storage.quarantinePath(quarantined.storageKey))).toBe(true);
    expect(await purge(quarantined.documentId)).toBe(false);
    expect(existsSync(storage.quarantinePath(quarantined.storageKey))).toBe(false);
    expect(await removedAt(quarantined.documentId)).not.toBeNull();

    const foreign = await uploaded('clean');
    await expect(purge(foreign.documentId, otherScope)).rejects.toBeInstanceOf(NotFoundException);
    await expect(storage.openClean(foreign.storageKey)).resolves.toBeDefined();
  });

  it('B5 deletes a clean copy the scanner promoted before its verdict committed', async () => {
    const doc = await uploaded('quarantined');
    await storage.promote(doc.storageKey);
    expect((await versionOf(doc.versionId)).status).toBe('quarantined');

    expect(await purge(doc.documentId)).toBe(true);

    await expect(storage.openClean(doc.storageKey)).rejects.toBeInstanceOf(StoredFileNotFoundError);
    expect(existsSync(storage.quarantinePath(doc.storageKey))).toBe(false);
  });

  it('B6 a purge rolled back after its delete still records document.purged on the retry', async () => {
    const doc = await uploaded('clean');
    await expect(
      withTx(db, scope, actor, async (tx) => {
        await service.purgeBytes(tx, scope, doc.documentId);
        throw new Error('a later handler failed');
      }),
    ).rejects.toThrow('a later handler failed');
    await expect(storage.openClean(doc.storageKey)).rejects.toBeInstanceOf(StoredFileNotFoundError);
    expect(await removedAt(doc.documentId)).toBeNull();
    audit.record.mockClear();

    expect(await purge(doc.documentId)).toBe(false);

    expect(await removedAt(doc.documentId)).not.toBeNull();
    const calls = purgedCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toMatchObject({
      entityId: doc.documentId,
      meta: { bytesFound: false },
    });
    expect(await purge(doc.documentId)).toBe(false);
    expect(purgedCalls()).toHaveLength(1);
  });
});
