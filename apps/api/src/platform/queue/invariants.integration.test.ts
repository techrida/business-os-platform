import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createParty,
  createTenantWithEntity,
  documents,
  documentVersions,
  numberSeries,
} from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import type { AlertInput } from '../alerts/alerts.service';
import type { Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import { type TxScope, systemActor, withTx } from '../db/tx';
import { DiskStorageAdapter, type StorageAdapter } from '../documents/storage.adapter';
import { LedgerService, type OpenItemInput } from '../../modules/ledger/ledger.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { InvariantsRunner } from './invariants.runner';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let storageRoot: string;
let storage: DiskStorageAdapter;
let tenants: TenantRunner;
let audit: AuditService;
let runner: InvariantsRunner;
let numberingTenant: TxScope | undefined;

const alerts = {
  raise: vi.fn((_scope: TxScope, _alert: AlertInput) => Promise.resolve({ sent: true })),
};
const ledger = new LedgerService();

interface TestTenant {
  scope: TxScope;
  customerId: string;
}

async function newTenant(): Promise<TestTenant> {
  const { tenantId, organizationId } = await createTenantWithEntity(appPool);
  const customer = await createParty(appPool, {
    tenantId,
    organizationId,
    kind: 'customer',
  });
  return { scope: { tenantId, organizationId }, customerId: customer.partyId };
}

async function newTenantWithoutAudit(): Promise<TxScope> {
  const tenantId = randomUUID();
  const organizationId = randomUUID();
  const code = `G13${randomUUID().slice(0, 8)}`;
  await asSuper('INSERT INTO app.tenants (id) VALUES ($1)', [tenantId]);
  await asSuper(
    `INSERT INTO app.organizations
       (id, tenant_id, organization_id, code, name, legal_name, is_default)
     VALUES ($1, $2, $1, $3, $4, $4, true)`,
    [organizationId, tenantId, code, `X-G13 ${code}`],
  );
  return { tenantId, organizationId };
}

function receivable(partyId: string, direction: 'debit' | 'credit', amount: string): OpenItemInput {
  return {
    side: 'receivable',
    direction,
    partyId,
    sourceType: direction === 'debit' ? 'tax_invoice' : 'payment',
    sourceId: randomUUID(),
    currency: 'NPR',
    amount,
    amountNpr: amount,
    fxRate: '1',
    documentDate: '2026-11-09',
    accountingDate: '2026-11-09',
  };
}

async function openItem(scope: TxScope, input: OpenItemInput): Promise<string> {
  const actor = systemActor('test');
  const { item } = await withTx(db, scope, actor, (tx) => ledger.openItem(tx, scope, actor, input));
  return item.id;
}

async function addSeries(scope: TxScope, key: string, nextValue: number): Promise<void> {
  await withTx(db, scope, systemActor('test'), async (tx) => {
    await tx.insert(numberSeries).values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      key,
      fiscalYear: '2083/84',
      prefix: key,
      nextValue,
    });
  });
}

async function recordAudit(scope: TxScope): Promise<void> {
  await withTx(db, scope, systemActor('test'), (tx) =>
    audit.record(tx, {
      action: 'test.entry',
      entityType: 'test',
      entityId: randomUUID(),
    }),
  );
}

async function asSuper(query: string, params: readonly unknown[] = []): Promise<void> {
  const superPool = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  try {
    const client = await superPool.connect();
    try {
      await client.query('SET session_replication_role = replica');
      await client.query(query, [...params]);
    } finally {
      client.release();
    }
  } finally {
    await superPool.end();
  }
}

function callsFor(tenantId: string): AlertInput[] {
  return alerts.raise.mock.calls
    .filter(([scope]) => scope.tenantId === tenantId)
    .map(([, input]) => input);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 12 });
  appPool.on('error', () => undefined);
  db = drizzle({ client: appPool });
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-x-g13-'));
  storage = new DiskStorageAdapter(storageRoot);
  tenants = new TenantRunner(db);
  audit = new AuditService(db);
  runner = new InvariantsRunner(tenants, audit, alerts as never, storage);
}, 180_000);

beforeEach(() => {
  alerts.raise.mockClear();
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

describe('InvariantsRunner', () => {
  it('a clean tenant raises no invariant alert and sends one anchor', async () => {
    const scope = await newTenantWithoutAudit();
    await recordAudit(scope);

    await runner.run(new Date());

    const tenantCalls = callsFor(scope.tenantId);
    expect(tenantCalls.filter((call) => call.rule === 'invariants.failed')).toHaveLength(0);
    const anchors = tenantCalls.filter((call) => call.rule === 'audit.anchor');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toMatchObject({
      dedupeKey: `audit.anchor:${new Date().toISOString().slice(0, 10)}`,
    });
    expect(anchors[0]?.message).toMatch(
      /^Audit anchor \d{4}-\d{2}-\d{2}: chain \d{4}-\d{2}, entry 1, hash [0-9a-f]{64}\.$/,
    );
  });

  it('finds a hole in the tax invoice series', async () => {
    const { scope } = await newTenant();
    numberingTenant = scope;
    await addSeries(scope, 'INV', 3);
    await addSeries(scope, 'CR', 5);

    await runner.run(new Date());

    expect(callsFor(scope.tenantId)).toContainEqual(
      expect.objectContaining({
        rule: 'invariants.failed',
        dedupeKey: `invariants.failed:numbering.gap:${new Date().toISOString().slice(0, 10)}`,
        message:
          'Numbering check failed: 1 number series do not match their documents. First: INV 2083/84: 2 numbers issued, 0 documents carry one.',
      }),
    );
  });

  it('finds an over-allocated open item', async () => {
    const { scope, customerId } = await newTenant();
    const debitItemId = await openItem(scope, receivable(customerId, 'debit', '100.00'));
    const creditItemId = await openItem(scope, receivable(customerId, 'credit', '150.00'));
    await asSuper(
      `INSERT INTO app.open_item_allocations
         (tenant_id, organization_id, debit_item_id, credit_item_id, amount)
       VALUES ($1, $2, $3, $4, $5)`,
      [scope.tenantId, scope.organizationId, debitItemId, creditItemId, '150.00'],
    );

    await runner.run(new Date());

    expect(callsFor(scope.tenantId)).toContainEqual(
      expect.objectContaining({
        rule: 'invariants.failed',
        dedupeKey: `invariants.failed:allocation.cap:${new Date().toISOString().slice(0, 10)}`,
        message: `Allocation check failed: 1 open items are allocated beyond their amount or below zero. First open item ${debitItemId}.`,
      }),
    );
  });

  it('finds a changed audit entry', async () => {
    const { scope } = await newTenant();
    await recordAudit(scope);
    await asSuper('UPDATE audit.audit_events SET action = $2 WHERE tenant_id = $1', [
      scope.tenantId,
      'tampered',
    ]);

    await runner.run(new Date());

    const month = new Date().toISOString().slice(0, 7);
    expect(callsFor(scope.tenantId)).toContainEqual(
      expect.objectContaining({
        rule: 'invariants.failed',
        dedupeKey: `invariants.failed:audit.chain:${new Date().toISOString().slice(0, 10)}`,
        message: `Audit chain check failed: ${month}: hash_mismatch at entry 1.`,
      }),
    );
  });

  it('finds a clean file missing from the store, and skips a removed document', async () => {
    const { scope } = await newTenant();
    const keptDocumentId = randomUUID();
    const removedDocumentId = randomUUID();
    const keptVersionId = randomUUID();
    const removedVersionId = randomUUID();

    await withTx(db, scope, systemActor('test'), async (tx) => {
      await tx.insert(documents).values([
        {
          id: keptDocumentId,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          ownerType: 'open_memo',
          ownerId: randomUUID(),
        },
        {
          id: removedDocumentId,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          ownerType: 'open_memo',
          ownerId: randomUUID(),
          removedAt: new Date(),
        },
      ]);
      await tx.insert(documentVersions).values([
        {
          id: keptVersionId,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          documentId: keptDocumentId,
          version: 1,
          filename: 'a.pdf',
          declaredMime: 'application/pdf',
          sizeBytes: 1,
          storageKey: `${scope.tenantId}/${keptVersionId}`,
          status: 'clean',
        },
        {
          id: removedVersionId,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          documentId: removedDocumentId,
          version: 1,
          filename: 'a.pdf',
          declaredMime: 'application/pdf',
          sizeBytes: 1,
          storageKey: `${scope.tenantId}/${removedVersionId}`,
          status: 'clean',
        },
      ]);
    });

    await runner.run(new Date());

    const missing = callsFor(scope.tenantId).find(
      (call) =>
        call.dedupeKey ===
        `invariants.failed:files.missing:${new Date().toISOString().slice(0, 10)}`,
    );
    expect(missing?.message).toContain('1 clean files are missing');
    expect(missing?.message).toContain(keptVersionId);
    expect(missing?.message).not.toContain(removedVersionId);
  });

  it('finds a stored file that no version knows', async () => {
    const { scope } = await newTenant();
    const versionId = randomUUID();
    const cleanTenantDir = join(storageRoot, 'clean', scope.tenantId);
    await mkdir(cleanTenantDir, { recursive: true });
    await writeFile(join(cleanTenantDir, versionId), Buffer.from('x'));

    await runner.run(new Date());

    const stray = callsFor(scope.tenantId).find(
      (call) =>
        call.dedupeKey === `invariants.failed:files.stray:${new Date().toISOString().slice(0, 10)}`,
    );
    expect(stray?.message).toContain('1 stored files belong to no document version');
    expect(stray?.message).toContain(versionId);
  });

  it('a check that throws becomes one alert and the other checks still run', async () => {
    const { scope } = await newTenant();
    await addSeries(scope, 'INV', 3);
    const brokenStorage = Object.assign(Object.create(storage) as StorageAdapter, {
      listCleanNames: vi.fn().mockRejectedValue(new Error('disk gone')),
    });
    const resilientRunner = new InvariantsRunner(tenants, audit, alerts as never, brokenStorage);

    await resilientRunner.run(new Date());

    const tenantCalls = callsFor(scope.tenantId);
    expect(tenantCalls).toContainEqual(
      expect.objectContaining({
        rule: 'invariants.failed',
        dedupeKey: `invariants.failed:files.stray:error:${new Date().toISOString().slice(0, 10)}`,
        message: 'Nightly check files.stray could not run: Error.',
      }),
    );
    expect(tenantCalls).toContainEqual(
      expect.objectContaining({
        dedupeKey: `invariants.failed:numbering.gap:${new Date().toISOString().slice(0, 10)}`,
      }),
    );
  });

  it('a second run on the same day raises the same dedupe keys', async () => {
    if (!numberingTenant) throw new Error('numbering tenant was not created by I2');

    await runner.run(new Date());
    const first = callsFor(numberingTenant.tenantId).map((call) => call.dedupeKey);
    await runner.run(new Date());
    const second = callsFor(numberingTenant.tenantId)
      .slice(first.length)
      .map((call) => call.dedupeKey);

    expect(first).toContain(
      `invariants.failed:numbering.gap:${new Date().toISOString().slice(0, 10)}`,
    );
    expect(second).toEqual(first);
  });
});
