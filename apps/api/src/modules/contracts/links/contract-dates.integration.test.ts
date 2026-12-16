import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_TEMPLATE_SIGNATURE_BLOCK } from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { kathmanduDateString } from '@bos/locale';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import {
  DocumentsService,
  type GeneratedFile,
} from '../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import { NotifyService } from '../../../platform/notify/notify.service';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import {
  CONTRACT_VERSION_OWNER_TYPE,
  ContractVersionOwnerPolicy,
} from '../contract-document.policy';
import { ContractSigningSweeper } from '../esign/contract-signing.sweeper';
import { InAppESign } from '../esign/in-app-esign';
import { runContractDates } from './contract-dates';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date();
const PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  Buffer.alloc(200, 0x20),
]);
const SECRET = 'an-integration-test-secret-of-32-plus-chars';

class MemoryStore implements LinkStore {
  claim(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let pool: Pool;
let ownerPool: Pool;
let systemPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scope: TxScope;
let audit: AuditService;
let tenants: TenantRunner;
let notify: NotifyService;
let documents: DocumentsService;
let storageRoot: string;
let templateId: string;
let sequence = 0;

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 2 });
  db = drizzle({ client: pool });
  fixture = await seedQuotationFixture(db);
  scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };
  audit = new AuditService(db);
  tenants = new TenantRunner(db, drizzle({ client: systemPool }));

  const queue = { add: vi.fn().mockResolvedValue({}) } as unknown as Queue;
  notify = new NotifyService(db, {} as never, {} as never, queue);
  vi.spyOn(notify, 'nudge').mockResolvedValue();

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-contract-dates-'));
  documents = new DocumentsService(
    db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(SECRET, new MemoryStore()),
    queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  documents.registerOwner(new ContractVersionOwnerPolicy(db));

  const inserted = await withTx(db, scope, systemActor('c17-dates-seed'), (tx) =>
    tx.execute<{ id: string }>(sql`
      INSERT INTO app.document_templates (
        tenant_id, organization_id, document_type, contract_type, name, status, layout, blocks,
        signature_block, published_at, wording_confirmed_at, wording_confirmed_by
      ) VALUES (
        ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'contract', 'nda',
        'C17 date test template', 'published', 'banded', '[]'::jsonb,
        ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb, now(), now(), ${fixture.ownerUserId}::uuid
      ) RETURNING id
    `),
  );
  templateId = inserted.rows[0]!.id;
});

afterAll(async () => {
  await pool?.end();
  await systemPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

describe('contract date job', () => {
  it('starts a signed contract when its day comes', async () => {
    const seeded = await seedContract({
      status: 'draft',
      signed: true,
      effectiveFrom: kathmanduDateString(NOW),
    });

    await expect(runDates()).resolves.toMatchObject({ started: 1 });
    await expect(runDates()).resolves.toMatchObject({ started: 0 });

    expect(await contractStatus(seeded.contractId)).toBe('active');
    expect(await auditCount(seeded.contractId, 'contract.activated')).toBe(1);
  });

  it('ends a contract after its last day', async () => {
    const seeded = await seedContract({
      status: 'active',
      effectiveTo: addDays(kathmanduDateString(NOW), -1),
    });

    await expect(runDates()).resolves.toMatchObject({ ended: 1 });
    await expect(runDates()).resolves.toMatchObject({ ended: 0 });

    expect(await contractStatus(seeded.contractId)).toBe('expired');
    expect(await auditCount(seeded.contractId, 'contract.expired')).toBe(1);
  });

  it('tells the owner once, 30 days before the end', async () => {
    const seeded = await seedContract({
      status: 'active',
      number: 'CON-T-7',
      effectiveTo: addDays(kathmanduDateString(NOW), 20),
    });

    await expect(runDates()).resolves.toMatchObject({ endNotices: 1 });
    await expect(runDates()).resolves.toMatchObject({ endNotices: 0 });

    const bells = await ownerPool.query<{
      title: string;
      link: string;
      dedupe_key: string;
      user_id: string;
    }>('SELECT title, link, dedupe_key, user_id FROM app.notifications WHERE dedupe_key = $1', [
      `contract.ending:${seeded.contractId}`,
    ]);
    expect(bells.rows).toEqual([
      {
        title: `Contract CON-T-7 ends on ${addDays(kathmanduDateString(NOW), 20)}`,
        link: `/contracts/${seeded.contractId}`,
        dedupe_key: `contract.ending:${seeded.contractId}`,
        user_id: fixture.ownerUserId,
      },
    ]);
    expect(await endNoticeSentAt(seeded.contractId)).not.toBeNull();
    expect(await auditCount(seeded.contractId, 'contract.end_notice_sent')).toBe(1);
  });

  it('sends no notice beyond 30 days or after the end', async () => {
    const far = await seedContract({
      status: 'active',
      effectiveTo: addDays(kathmanduDateString(NOW), 31),
    });
    const expired = await seedContract({
      status: 'expired',
      effectiveTo: addDays(kathmanduDateString(NOW), -1),
    });

    await expect(runDates()).resolves.toMatchObject({ endNotices: 0 });

    const bells = await ownerPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM app.notifications WHERE dedupe_key IN ($1, $2)',
      [`contract.ending:${far.contractId}`, `contract.ending:${expired.contractId}`],
    );
    expect(Number(bells.rows[0]?.count)).toBe(0);
    expect(await endNoticeSentAt(far.contractId)).toBeNull();
    expect(await endNoticeSentAt(expired.contractId)).toBeNull();
  });

  it('runs the date steps from the signing job', async () => {
    const seeded = await seedContract({
      status: 'draft',
      signed: true,
      effectiveFrom: kathmanduDateString(NOW),
    });
    const sweeper = new ContractSigningSweeper(
      tenants,
      new InAppESign(audit),
      audit,
      notify,
      documents,
      { htmlToPdf: vi.fn().mockResolvedValue(PDF) },
      null,
      () => NOW,
    );

    await expect(sweeper.sweep(scope, systemActor('contract-signing'))).resolves.toMatchObject({
      started: 1,
    });
    expect(await contractStatus(seeded.contractId)).toBe('active');
  });
});

async function seedContract(input: {
  status: 'draft' | 'active' | 'expired';
  signed?: boolean;
  number?: string;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
}): Promise<{ contractId: string; versionId: string | null }> {
  const contractId = randomUUID();
  const versionId = input.signed ? randomUUID() : null;
  const actor = systemActor('contract-signing-test');
  const seq = ++sequence;
  const number = input.number ?? `CON-C17-DATE-${String(seq).padStart(4, '0')}`;

  await withTx(db, scope, actor, async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.contracts (
        id, tenant_id, organization_id, number, seq, fiscal_year, contract_type, customer_party_id,
        title, status, effective_from, effective_to, owner_user_id, created_by
      ) VALUES (
        ${contractId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${number},
        ${seq}, '2083/84', 'nda', ${fixture.customerPartyId}::uuid,
        'C17 date test contract', ${input.status}, ${input.effectiveFrom ?? null}::date,
        ${input.effectiveTo ?? null}::date, ${fixture.ownerUserId}::uuid, ${fixture.ownerUserId}::uuid
      )
    `);
    if (versionId === null) return;

    await tx.execute(sql`
      INSERT INTO app.contract_versions (
        id, tenant_id, organization_id, contract_id, version_no, status, template_id,
        template_snapshot, clauses, created_by
      ) VALUES (
        ${versionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${contractId}::uuid, 1, 'draft', ${templateId}::uuid,
        ${JSON.stringify({
          templateId,
          name: 'C17 date test',
          layout: 'banded',
          blocks: [],
          signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
          takenAt: NOW.toISOString(),
        })}::jsonb,
        '[]'::jsonb, ${fixture.ownerUserId}::uuid
      )
    `);
    await tx.execute(sql`
      UPDATE app.contract_versions SET status = 'approved', approved_at = ${NOW}
       WHERE id = ${versionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.contract_versions
         SET status = 'signed', signed_at = ${NOW}, signed_via = 'upload'
       WHERE id = ${versionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.contracts SET current_version_id = ${versionId}::uuid WHERE id = ${contractId}::uuid
    `);
  });

  if (versionId !== null) {
    const file: GeneratedFile = {
      filename: `signed-${versionId}.pdf`,
      declaredMime: 'application/pdf',
      bytes: PDF,
    };
    const created = await withTx(db, scope, actor, (tx) =>
      documents.createGenerated(
        tx,
        { ownerType: CONTRACT_VERSION_OWNER_TYPE, ownerId: versionId },
        file,
      ),
    );
    await documents.receiveGenerated(created, file, { scope, actor });
    await withTx(db, scope, actor, (tx) =>
      tx.execute(sql`
        UPDATE app.contract_versions SET signed_copy_document_id = ${created.documentId}::uuid
         WHERE id = ${versionId}::uuid
      `),
    );
  }

  return { contractId, versionId };
}

function runDates() {
  return runContractDates({ tenants, audit, notify }, scope, systemActor('contract-signing'), NOW);
}

function addDays(day: string, days: number): string {
  const moved = new Date(`${day}T00:00:00.000Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

async function auditCount(entityId: string, action: string): Promise<number> {
  const result = await ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function contractStatus(contractId: string): Promise<string> {
  const result = await ownerPool.query<{ status: string }>(
    'SELECT status FROM app.contracts WHERE id = $1',
    [contractId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error(`contract ${contractId} is missing`);
  return row.status;
}

async function endNoticeSentAt(contractId: string): Promise<Date | null> {
  const result = await ownerPool.query<{ end_notice_sent_at: Date | null }>(
    'SELECT end_notice_sent_at FROM app.contracts WHERE id = $1',
    [contractId],
  );
  return result.rows[0]?.end_notice_sent_at ?? null;
}
