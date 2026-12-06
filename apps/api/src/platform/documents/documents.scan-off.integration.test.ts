// DOCUMENTS_SCAN_MODE=off end to end against a real Postgres 16 (Testcontainers, migrations as bos_owner, queries as
// bos_app) and the real DiskStorageAdapter on a temp dir. Audit is a recording stub; the queues are recording fakes.
// No clamd exists in off mode: the processor and sweeper get none, so any call to one would throw.
// Also proves the reverse: with the default mode (clamav) an upload never ends with engine 'none'.
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/platform/documents/documents.scan-off.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { createTenantWithEntity } from '@bos/db';
import type { Job, Queue } from 'bullmq';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DocumentsScanMode } from '../config/config';
import type { Db } from '../db/db.module';
import { withTx, type Actor, type TxScope } from '../db/tx';
import { ClamdClient } from './clamd.client';
import { DOCS_SCAN_JOB, type ScanJobData } from './documents.ports';
import { DocumentsService } from './documents.service';
import { eicarBytes, startFakeClamd, type FakeClamd } from './fake-clamd';
import { SCAN_SKIPPED_RESULT, UNSCANNED_ENGINE } from './finish-unscanned';
import {
  SCAN_FAILED_INFRA,
  SCAN_JOB_OPTIONS,
  ScanProcessor,
  ScanSweepProcessor,
} from './scan.processor';
import { SignedLinks, type LinkStore } from './signed-link';
import { DiskStorageAdapter } from './storage.adapter';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

// requestTx() reads the HTTP request context, which does not exist here; everything else in tx.ts is real.
const current = vi.hoisted((): { scope: TxScope; actor: Actor } => ({
  scope: { tenantId: '', organizationId: '' },
  actor: { kind: 'user', id: '', correlationId: 'test-correlation' },
}));
vi.mock('../db/tx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/tx')>();
  return { ...actual, requestTx: () => ({ scope: current.scope, actor: current.actor }) };
});

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const MINUTE = 60_000;
const USER = randomUUID();
const PDF = () => Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

class MemoryStore implements LinkStore {
  claim(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let pool: Pool;
let db: Db;
let storageRoot: string;
let storage: DiskStorageAdapter;
let fakeClamd: FakeClamd;
let deadPort: number;

const authz = { assert: vi.fn() };
const audit = { record: vi.fn().mockResolvedValue(undefined) };
const notify = { notifyUser: vi.fn().mockResolvedValue(undefined) };
const queue = { add: vi.fn().mockResolvedValue({}) };
/** The sweeper's view of the scan queue: no live jobs, and add() recorded. */
const sweepQueue = { getJobs: vi.fn().mockResolvedValue([]), add: vi.fn().mockResolvedValue({}) };

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appBypassUrl, max: 8 });
  db = drizzle({ client: pool });
  const { tenantId, organizationId } = await createTenantWithEntity(pool);
  current.scope = { tenantId, organizationId };
  current.actor = { kind: 'user', id: USER, correlationId: 'test-correlation' };
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-scan-off-it-'));
  storage = new DiskStorageAdapter(storageRoot);
  fakeClamd = await startFakeClamd();
  const dead = await startFakeClamd();
  deadPort = dead.port;
  await dead.close(); // nobody listens on this port any more
});

afterAll(async () => {
  await fakeClamd?.close();
  await pool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

beforeEach(() => {
  authz.assert.mockReset();
  audit.record.mockClear();
  queue.add.mockReset().mockResolvedValue({});
  sweepQueue.add.mockClear();
});

// ---------------------------------------------------------------------------------------- helpers

function serviceIn(mode: DocumentsScanMode | undefined): DocumentsService {
  const service = new DocumentsService(
    db,
    storage,
    new SignedLinks('a-scan-off-test-secret-of-32-plus-chars', new MemoryStore()),
    queue as unknown as Queue,
    authz,
    audit,
    mode,
  );
  service.registerOwner({
    ownerType: 'test_memo',
    resource: (scope) =>
      Promise.resolve({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        ownerUserId: USER,
      }),
  });
  return service;
}

/** Creates a document and sends its bytes through the real receive path of `service`. */
async function upload(service: DocumentsService) {
  const who = { scope: current.scope, actor: current.actor };
  const created = await withTx(db, who.scope, who.actor, (tx) =>
    service.create(tx, {
      ownerType: 'test_memo',
      ownerId: randomUUID(),
      filename: 'invoice.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: PDF().length,
    }),
  );
  const dto = await service.receiveContent(
    created.versionId,
    Readable.from([PDF()]),
    PDF().length,
    {
      documentId: created.documentId,
      who,
    },
  );
  return { ...created, dto };
}

async function row(versionId: string) {
  const { rows } = await pool.query<{
    status: string;
    scan_engine: string | null;
    storage_key: string;
    current_version_id: string | null;
  }>(
    `SELECT v.status, v.scan_engine, v.storage_key, d.current_version_id
       FROM app.document_versions v JOIN app.documents d ON d.id = v.document_id WHERE v.id = $1`,
    [versionId],
  );
  const r = rows[0];
  if (r === undefined) throw new Error('no such version');
  return r;
}

/** The result and engine of every `document.scanned` audit event recorded for one version. */
const scannedAudits = (versionId: string) =>
  audit.record.mock.calls
    .map(
      ([, event]) => event as { action: string; entityId: string; meta?: Record<string, unknown> },
    )
    .filter((e) => e.action === 'document.scanned' && e.entityId === versionId)
    .map((e) => ({ result: e.meta?.['result'], engine: e.meta?.['engine'] }));
const SKIPPED = { result: SCAN_SKIPPED_RESULT, engine: UNSCANNED_ENGINE };

const job = (versionId: string): ScanJobData => ({ versionId, ...current.scope });
const bullJob = (data: ScanJobData, attemptsMade: number) =>
  ({
    name: DOCS_SCAN_JOB,
    data,
    attemptsMade,
    opts: { attempts: SCAN_JOB_OPTIONS.attempts },
  }) as unknown as Job<ScanJobData>;

// startWaitMs 0: a closed port is a scanner that is down, not one that is still starting (X-C11 waits otherwise).
const clamdAt = (port: number) =>
  new ClamdClient({ host: '127.0.0.1', port, timeoutMs: 2_000, startWaitMs: 0 });
/** No clamd in off mode: the processor gets none, so any scan call would throw a TypeError. */
const offProcessor = () => new ScanProcessor(db, storage, null, audit, notify, 'off');
const offSweeper = () =>
  new ScanSweepProcessor(db, sweepQueue as unknown as Queue, storage, 'off', audit);

// ------------------------------------------------------------------------------------------ tests

describe('DOCUMENTS_SCAN_MODE=off: an upload is finished without a scanner', () => {
  it('ends clean with engine none and a skipped-scan audit, queues no docs.scan job and calls no clamd', async () => {
    const u = await upload(serviceIn('off'));

    expect(u.dto).toMatchObject({ id: u.versionId, status: 'clean' });
    // The API reports no scan time for a file no scanner looked at.
    expect(u.dto.scannedAt).toBeNull();
    const r = await row(u.versionId);
    expect(r).toMatchObject({
      status: 'clean',
      scan_engine: UNSCANNED_ENGINE,
      current_version_id: u.versionId,
    });
    // The bytes moved to clean storage: they can be served.
    expect(existsSync(join(storageRoot, 'clean', r.storage_key))).toBe(true);
    expect(existsSync(storage.quarantinePath(r.storage_key))).toBe(false);
    expect(queue.add).not.toHaveBeenCalled();
    expect(scannedAudits(u.versionId)).toEqual([SKIPPED]);
  });

  it('still refuses a file whose content does not match its declared type', async () => {
    const service = serviceIn('off');
    const who = { scope: current.scope, actor: current.actor };
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(300)]);
    const created = await withTx(db, who.scope, who.actor, (tx) =>
      service.create(tx, {
        ownerType: 'test_memo',
        ownerId: randomUUID(),
        filename: 'invoice.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: exe.length,
      }),
    );
    await expect(
      service.receiveContent(created.versionId, Readable.from([exe]), exe.length, {
        documentId: created.documentId,
        who,
      }),
    ).rejects.toThrow(/does not match its declared type/);
    expect((await row(created.versionId)).status).toBe('rejected');
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('a docs.scan job queued before the switch finishes on its first attempt, with no clamd', async () => {
    const u = await upload(serviceIn('clamav'));
    expect(u.dto.status).toBe('quarantined');
    expect(await offProcessor().process(bullJob(job(u.versionId), 0))).toBe('clean');
    expect(await row(u.versionId)).toMatchObject({
      status: 'clean',
      scan_engine: UNSCANNED_ENGINE,
    });
    expect(scannedAudits(u.versionId)).toEqual([SKIPPED]);
  });

  it('the sweeper finishes versions left quarantined or scanner-failed before the switch, and queues nothing', async () => {
    const stuck = await upload(serviceIn('clamav'));
    const failed = await upload(serviceIn('clamav'));
    // The scanner was unreachable on the last attempt: scan_failed, marked as an infrastructure failure.
    const clamavProcessor = new ScanProcessor(db, storage, clamdAt(deadPort), audit, notify);
    expect(
      await clamavProcessor.process(bullJob(job(failed.versionId), SCAN_JOB_OPTIONS.attempts - 1)),
    ).toBe('scan_failed');
    expect((await row(failed.versionId)).scan_engine).toBe(SCAN_FAILED_INFRA);

    const result = await offSweeper().sweep(new Date(Date.now() + 16 * MINUTE));

    expect(result).toMatchObject({ requeued: 0, reset: 1, finished: 2 });
    for (const v of [stuck, failed]) {
      expect(await row(v.versionId)).toMatchObject({
        status: 'clean',
        scan_engine: UNSCANNED_ENGINE,
        current_version_id: v.versionId,
      });
      expect(scannedAudits(v.versionId)).toEqual([SKIPPED]);
    }
    expect(sweepQueue.add).not.toHaveBeenCalled();
  });
});

describe('DOCUMENTS_SCAN_MODE=off: a lost file', () => {
  it('ends scan_failed in the sweep, so it is not listed again and the next stuck version is still finished', async () => {
    const lost = await upload(serviceIn('clamav'));
    const next = await upload(serviceIn('clamav'));
    await unlink(storage.quarantinePath((await row(lost.versionId)).storage_key));

    const result = await offSweeper().sweep(new Date(Date.now() + 16 * MINUTE));

    expect(result).toMatchObject({ finished: 1, missing: 1, requeued: 0 });
    expect(await row(lost.versionId)).toMatchObject({ status: 'scan_failed', scan_engine: null });
    expect(await row(next.versionId)).toMatchObject({
      status: 'clean',
      scan_engine: UNSCANNED_ENGINE,
    });
    // A second sweep finds nothing left to do.
    expect(await offSweeper().sweep(new Date(Date.now() + 32 * MINUTE))).toMatchObject({
      finished: 0,
      missing: 0,
    });
  });
});

describe('switching the scan back on', () => {
  it('scans bytes an unscanned finish promoted without marking, instead of trusting them as a clamd verdict', async () => {
    // Off mode moved the bytes to clean storage, then its clean mark failed; clamd is back before the sweeper ran.
    // The test bytes (written only to the WSL temp dir) hold the EICAR test string, which the fake clamd flags.
    const u = await upload(serviceIn('clamav'));
    const { storage_key: key } = await row(u.versionId);
    await writeFile(storage.quarantinePath(key), Buffer.concat([eicarBytes(), PDF()]));
    await storage.promote(key);

    const processor = new ScanProcessor(db, storage, clamdAt(fakeClamd.port), audit, notify);
    expect(await processor.scanVersion(job(u.versionId), true)).toBe('infected');
    expect((await row(u.versionId)).status).toBe('infected');
    expect(existsSync(join(storageRoot, 'clean', key))).toBe(false);
    expect(scannedAudits(u.versionId)).toEqual([]);
  });
});

describe('DOCUMENTS_SCAN_MODE=clamav (the default) is unchanged', () => {
  it.each([['clamav' as const], [undefined]])(
    'mode %s: the upload waits for its scan, and the clamd verdict is never labelled engine none',
    async (mode) => {
      const u = await upload(serviceIn(mode));
      expect(u.dto.status).toBe('quarantined');
      expect(queue.add).toHaveBeenCalledWith(
        DOCS_SCAN_JOB,
        job(u.versionId),
        expect.objectContaining({ jobId: u.versionId }),
      );

      const processor = new ScanProcessor(
        db,
        storage,
        clamdAt(fakeClamd.port),
        audit,
        notify,
        mode,
      );
      expect(await processor.scanVersion(job(u.versionId), true)).toBe('clean');
      const r = await row(u.versionId);
      expect(r.status).toBe('clean');
      expect(r.scan_engine).not.toBe(UNSCANNED_ENGINE);
      expect(r.scan_engine).not.toBeNull();
      expect(scannedAudits(u.versionId).map((a) => a.result)).toEqual(['clean']);
    },
  );

  it('a clamav sweep re-queues a stuck version instead of finishing it unscanned', async () => {
    const stuck = await upload(serviceIn('clamav'));
    const sweeper = new ScanSweepProcessor(db, sweepQueue as unknown as Queue, storage);
    const result = await sweeper.sweep(new Date(Date.now() + 16 * MINUTE));
    expect(result.finished).toBe(0);
    expect(sweepQueue.add).toHaveBeenCalledWith(
      DOCS_SCAN_JOB,
      job(stuck.versionId),
      expect.anything(),
    );
    expect((await row(stuck.versionId)).status).toBe('quarantined');
  });

  it('refuses to build a clamav processor without a clamd client, and an off sweeper without an audit port', () => {
    expect(() => new ScanProcessor(db, storage, null, audit, notify, 'clamav')).toThrow(/clamav/);
    expect(
      () => new ScanSweepProcessor(db, sweepQueue as unknown as Queue, storage, 'off', null),
    ).toThrow(/audit/);
  });
});
