import 'reflect-metadata';

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_TEMPLATE_SIGNATURE_BLOCK } from '@bos/contracts';
import { createPortalUser } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import {
  CONTRACT_VERSION_OWNER_TYPE,
  ContractVersionOwnerPolicy,
} from '../contract-document.policy';
import { ContractSignerOwnerPolicy } from './signer-owner.policy';
import { ContractSigningSweeper } from './contract-signing.sweeper';
import { CONTRACT_CONSENT_TEXT_VERSION } from '@bos/contracts';
import type { ContractSignedHook } from './esign.adapter';
import { InAppESign } from './in-app-esign';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { NotifyEmailInput } from '../../../platform/notify/notify.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'c16-contract-signing-links-test-secret';
const PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  Buffer.alloc(200, 0x20),
]);
const PDF_SHA256 = createHash('sha256').update(PDF).digest('hex');
const SIGNED_SOURCE_SHA = createHash('sha256').update('signed source').digest();
const NOW = new Date('2026-12-14T12:00:00.000Z');

class MemoryStore implements LinkStore {
  claim(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

function createCopyHookMock() {
  return vi.fn<ContractSignedHook['onVersionSigned']>(() =>
    Promise.resolve({ evidenceFiled: false }),
  );
}

function createEmailMock() {
  return vi
    .fn<(tx: DbTransaction, input: NotifyEmailInput) => Promise<void>>()
    .mockResolvedValue(undefined);
}

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let systemPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scope: TxScope;
let storageRoot: string;
let templateId: string;
let customerUserId: string;
let sweeper: ContractSigningSweeper;
let copyHook: { onVersionSigned: ReturnType<typeof createCopyHookMock> };
let email: ReturnType<typeof createEmailMock>;
let renderedHtml: string[];
let seq = 0;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 2 });
  db = drizzle({ client: appPool });
  fixture = await seedQuotationFixture(db);
  scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };

  const { rows: orgRows } = await ownerPool.query<{ id: string }>(
    'SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND party_id = $2 AND kind = $3',
    [scope.tenantId, fixture.customerPartyId, 'customer'],
  );
  const customerOrgId = orgRows[0]?.id;
  if (customerOrgId === undefined) throw new Error('C16 fixture has no customer identity org.');
  customerUserId = (
    await createPortalUser(appPool, { tenantId: scope.tenantId, idpOrgId: customerOrgId })
  ).userId;

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-contract-signing-'));
  const documents = new DocumentsService(
    db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(SECRET, new MemoryStore()),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  documents.registerOwner(new ContractVersionOwnerPolicy(db));
  documents.registerOwner(new ContractSignerOwnerPolicy(db));

  const notify = {
    notifyUser: vi.fn().mockResolvedValue(undefined),
    notifyRole: vi.fn().mockResolvedValue(undefined),
    notifyEmail: createEmailMock(),
    nudge: vi.fn().mockResolvedValue(undefined),
  };
  email = notify.notifyEmail;
  copyHook = { onVersionSigned: createCopyHookMock() };
  renderedHtml = [];
  const pdf = {
    htmlToPdf: vi.fn((html: string) => {
      renderedHtml.push(html);
      return Promise.resolve(PDF);
    }),
  };
  const audit = new AuditService(db);
  sweeper = new ContractSigningSweeper(
    new TenantRunner(db, drizzle({ client: systemPool })),
    new InAppESign(audit),
    audit,
    notify as never,
    documents,
    pdf,
    copyHook,
    () => NOW,
  );

  const { rows } = await withTx(db, scope, systemActor('c16-signing-test-seed'), (tx) =>
    tx.execute<{ id: string }>(sql`
      INSERT INTO app.document_templates (
        tenant_id, organization_id, document_type, contract_type, name, status, layout, blocks,
        signature_block, published_at, wording_confirmed_at, wording_confirmed_by
      ) VALUES (
        ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'contract', 'nda',
        'C16 signed copy', 'published', 'banded', '[]'::jsonb,
        ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb, now(), now(), ${fixture.ownerUserId}::uuid
      ) RETURNING id`),
  );
  templateId = rows[0]!.id;
  await withTx(db, scope, systemActor('c16-signing-switch-test'), (tx) =>
    tx.execute(sql`
      INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
              'outbound.contract_signing', 1, 'true'::jsonb)`),
  );
});

afterAll(async () => {
  await appPool?.end();
  await systemPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

async function seedRequest(options: {
  completed?: boolean;
  expiresAt: Date;
}): Promise<{ requestId: string; contractId: string; versionId: string }> {
  const completed = options.completed ?? false;
  const contractId = randomUUID();
  const versionId = randomUUID();
  const requestId = randomUUID();
  const customerSignerId = randomUUID();
  const companySignerId = randomUUID();
  const completedAt = completed ? NOW : null;
  const status = completed ? 'signed' : 'out_for_signature';
  const snapshot = {
    templateId,
    name: 'C16 signed copy',
    layout: 'banded',
    blocks: [],
    signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
    takenAt: NOW.toISOString(),
  };
  await withTx(db, scope, systemActor('c16-signing-test-seed'), async (tx) => {
    const seqValue = ++seq;
    await tx.execute(sql`
      INSERT INTO app.contracts (
        id, tenant_id, organization_id, number, seq, fiscal_year, contract_type,
        customer_party_id, title, owner_user_id, created_by
      ) VALUES (
        ${contractId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${`CON-C16-${String(seqValue).padStart(4, '0')}`}, ${seqValue}, '2083/84', 'nda',
        ${fixture.customerPartyId}::uuid, 'C16 confidentiality agreement',
        ${fixture.ownerUserId}::uuid, ${fixture.ownerUserId}::uuid
      )`);
    await tx.execute(sql`
      INSERT INTO app.contract_versions (
        id, tenant_id, organization_id, contract_id, version_no, status, template_id,
        template_snapshot, clauses, submitted_title, submitted_customer_name, submitted_issuer_name,
        content_sha256, rendered_sha256, render_state, submitted_at, approved_at,
        signed_at, signed_via, created_by
      ) VALUES (
        ${versionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${contractId}::uuid, 1, 'draft', ${templateId}::uuid, ${JSON.stringify(snapshot)}::jsonb,
        '[{"key":"scope","title":"Scope","body":"Keep the information confidential."}]'::jsonb,
        'C16 confidentiality agreement', 'Acme Pvt. Ltd.', 'Techrida Pvt. Ltd.',
        ${SIGNED_SOURCE_SHA}, ${SIGNED_SOURCE_SHA}, 'rendered', null, null,
        null, null, ${fixture.ownerUserId}::uuid
      )`);
    await tx.execute(sql`
      UPDATE app.contract_versions
         SET status = 'approved', submitted_at = ${NOW}, approved_at = ${NOW}
       WHERE id = ${versionId}::uuid`);
    await tx.execute(sql`
      UPDATE app.contract_versions
         SET status = ${status}, signed_at = ${completedAt}, signed_via = ${completed ? 'in_app' : null}
       WHERE id = ${versionId}::uuid`);
    await tx.execute(sql`
      UPDATE app.contracts SET current_version_id = ${versionId}::uuid
       WHERE tenant_id = ${scope.tenantId}::uuid AND organization_id = ${scope.organizationId}::uuid
         AND id = ${contractId}::uuid`);
    await tx.execute(sql`
      INSERT INTO app.contract_signature_requests (
        id, tenant_id, organization_id, contract_version_id, status, document_sha256,
        expires_at, sent_by, completed_at
      ) VALUES (
        ${requestId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${versionId}::uuid, ${completed ? 'completed' : 'sent'}, ${SIGNED_SOURCE_SHA},
        ${options.expiresAt}, ${fixture.ownerUserId}::uuid, ${completedAt}
      )`);
    await tx.execute(sql`
      INSERT INTO app.contract_signers (
        id, tenant_id, organization_id, request_id, seq, party, user_id, name, email,
        status, method, typed_name, signed_at, consent_text_version
      ) VALUES
        (${customerSignerId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
         ${requestId}::uuid, 1, 'customer', ${customerUserId}::uuid, 'Parbati Rai', 'parbati@example.test',
         ${completed ? 'signed' : 'pending'}, ${completed ? 'typed' : null},
         ${completed ? 'Parbati Rai' : null}, ${completedAt}, ${completed ? CONTRACT_CONSENT_TEXT_VERSION : null}),
        (${companySignerId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
         ${requestId}::uuid, 2, 'company', ${fixture.ownerUserId}::uuid, 'Mohan Shrestha', 'mohan@example.test',
         ${completed ? 'signed' : 'pending'}, ${completed ? 'typed' : null},
         ${completed ? 'Mohan Shrestha' : null}, ${completedAt}, ${completed ? CONTRACT_CONSENT_TEXT_VERSION : null})`);
  });
  return { requestId, contractId, versionId };
}

const worker = () => systemActor('contract-signing');

describe('contract signing sweeper', () => {
  it('S1 expires an open request once and updates its version and event log', async () => {
    const seeded = await seedRequest({ expiresAt: new Date(NOW.getTime() - 60_000) });

    await expect(sweeper.sweep(scope, worker())).resolves.toMatchObject({ expired: 1 });
    await expect(sweeper.sweep(scope, worker())).resolves.toMatchObject({ expired: 0 });

    const { rows } = await ownerPool.query<{
      request_status: string;
      version_status: string;
      event_count: number;
    }>(
      `SELECT r.status AS request_status, v.status AS version_status,
              (SELECT count(*)::int FROM app.contract_signature_events e
                WHERE e.request_id = r.id AND e.kind = 'expired') AS event_count
         FROM app.contract_signature_requests r
         JOIN app.contract_versions v ON v.id = r.contract_version_id
        WHERE r.id = $1`,
      [seeded.requestId],
    );
    expect(rows[0]).toEqual({
      request_status: 'expired',
      version_status: 'expired',
      event_count: 1,
    });
  });

  it('S2 reminds a request once inside the three-day window', async () => {
    const seeded = await seedRequest({ expiresAt: new Date(NOW.getTime() + 2 * 86_400_000) });
    email.mockClear();

    await expect(sweeper.sweep(scope, worker())).resolves.toMatchObject({ reminded: 1 });
    await expect(sweeper.sweep(scope, worker())).resolves.toMatchObject({ reminded: 0 });

    const { rows } = await ownerPool.query<{ reminded_at: Date | null; count: number }>(
      `SELECT r.reminded_at,
              (SELECT count(*)::int FROM app.contract_signature_events e
                WHERE e.request_id = r.id AND e.kind = 'reminded') AS count
         FROM app.contract_signature_requests r WHERE r.id = $1`,
      [seeded.requestId],
    );
    expect(rows[0]?.reminded_at).not.toBeNull();
    expect(rows[0]?.count).toBe(1);
    expect(email).toHaveBeenCalledTimes(1);
    const delivered = email.mock.calls[0]?.[1];
    expect(delivered?.template).toBe('contract.signing_reminder');
    expect(delivered?.dedupeKey?.startsWith(`contract.signing_reminder:${seeded.requestId}:`)).toBe(
      true,
    );
  });

  it('S3 records a reminder without emailing the customer while signing is off', async () => {
    const seeded = await seedRequest({ expiresAt: new Date(NOW.getTime() + 2 * 86_400_000) });
    email.mockClear();

    await withTx(db, scope, systemActor('c16-signing-switch-test'), (tx) =>
      tx.execute(sql`
        INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
                'outbound.contract_signing', 2, 'false'::jsonb)`),
    );
    await expect(sweeper.sweep(scope, worker())).resolves.toMatchObject({ reminded: 1 });

    const { rows } = await ownerPool.query<{ reminded_at: Date | null; count: number }>(
      `SELECT r.reminded_at,
              (SELECT count(*)::int FROM app.contract_signature_events e
                WHERE e.request_id = r.id AND e.kind = 'reminded') AS count
         FROM app.contract_signature_requests r WHERE r.id = $1`,
      [seeded.requestId],
    );
    expect(rows[0]?.reminded_at).not.toBeNull();
    expect(rows[0]?.count).toBe(1);
    expect(email).not.toHaveBeenCalled();
  });

  it('X1 and X2 creates the executed copy once with every signer and the signed hash', async () => {
    const seeded = await seedRequest({
      completed: true,
      expiresAt: new Date(NOW.getTime() + 86_400_000),
    });
    renderedHtml = [];
    copyHook.onVersionSigned.mockClear();

    await expect(sweeper.copies(scope, worker())).resolves.toMatchObject({ made: 1 });
    await expect(sweeper.copies(scope, worker())).resolves.toMatchObject({ made: 0 });

    const { rows } = await ownerPool.query<{
      completed_document_id: string | null;
      completed_sha256: Buffer | null;
      version_document_id: string | null;
      owner_type: string | null;
      file_status: string | null;
    }>(
      `SELECT r.completed_document_id, r.completed_sha256, v.signed_copy_document_id AS version_document_id,
              d.owner_type, dv.status AS file_status
         FROM app.contract_signature_requests r
         JOIN app.contract_versions v ON v.id = r.contract_version_id
         LEFT JOIN app.documents d ON d.id = r.completed_document_id
         LEFT JOIN app.document_versions dv ON dv.id = d.current_version_id
        WHERE r.id = $1`,
      [seeded.requestId],
    );
    expect(rows[0]?.completed_document_id).toBeTruthy();
    expect(rows[0]?.completed_sha256?.toString('hex')).toBe(PDF_SHA256);
    expect(rows[0]?.version_document_id).toBe(rows[0]?.completed_document_id);
    expect(rows[0]?.owner_type).toBe(CONTRACT_VERSION_OWNER_TYPE);
    expect(rows[0]?.file_status).toBe('clean');
    expect(renderedHtml).toHaveLength(1);
    expect(renderedHtml[0]).toContain('Signature record');
    expect(renderedHtml[0]).toContain('Parbati Rai');
    expect(renderedHtml[0]).toContain('Mohan Shrestha');
    expect(renderedHtml[0]).toContain(seeded.requestId);
    expect(renderedHtml[0]).toContain(SIGNED_SOURCE_SHA.toString('hex'));
    expect(copyHook.onVersionSigned).toHaveBeenCalledTimes(1);
    expect(copyHook.onVersionSigned).toHaveBeenCalledWith(
      expect.anything(),
      scope,
      expect.objectContaining({ kind: 'system', id: 'system:contract-signing' }),
      expect.objectContaining({
        contractId: seeded.contractId,
        versionId: seeded.versionId,
        signedVia: 'in_app',
      }),
    );
  });
});
