// The contract render sweeper and the PDF routes against real Postgres (P7 unit C14, tests R1 to R4). Real: the
// migrations (0925's guard lets the render columns change on a frozen version), the real TenantRunner, the real
// DocumentsService on a temp dir with the real ContractVersionOwnerPolicy registered (a generated file is clean at
// once, so no scan runs), the real AuditService, ContractDocumentService. Faked: the PDF maker (fixed bytes, or a
// throw), the scan queue, the documents authz port, the request caller, the sweeper's clock.
// Versions are seeded by SQL (an NDA needs no quotation): contract, draft version, current_version_id, then the move
// to approved, so a failure here comes from the sweeper, the policy or the document service only.
// Needs Docker. Run: pnpm --filter @bos/api exec vitest run src/modules/contracts/render/contract-render.integration.test.ts
import 'reflect-metadata';

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  type Permission,
  type Scope,
  type TemplateBlock,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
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
import { MAX_RENDER_ATTEMPTS, nextRetryPauseMs } from '../../quotations/render/render-retry';
import { ContractDocumentService } from '../contract-document.service';
import {
  CONTRACT_VERSION_OWNER_TYPE,
  ContractVersionOwnerPolicy,
} from '../contract-document.policy';
import { ContractRenderSweeper } from './contract-render.sweeper';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';

// What the fake PDF maker answers: a small, valid-looking PDF, always the same bytes.
const PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  Buffer.alloc(200, 0x20),
]);
const PDF_SHA256 = createHash('sha256').update(PDF).digest('hex');

class MemoryStore implements LinkStore {
  private readonly keys = new Set<string>();
  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

const BLOCKS: TemplateBlock[] = [
  { key: 'parties', title: 'Parties', body: 'Between us and Acme.', shown: true },
  { key: 'secrecy', title: 'Secrecy', body: 'Keep it secret.', shown: true },
];

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
/** bos_system: skips row-level security, as the worker's tenant list does (TenantRunner, 0312). */
let systemPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let storageRoot: string;
let sweeper: ContractRenderSweeper;
let documentService: ContractDocumentService;
let templateId: string;
/** The sweeper's clock: starts at the real time and only moves forward. */
let clockNow = new Date();
let nextSeq = 1;
/** R1's rendered version, used again by R4. */
let renderedVersionId = '';

const pdf = { htmlToPdf: vi.fn<(html: string) => Promise<Buffer>>() };

const principalNow = (): Principal => ({
  userId: f.ownerUserId,
  zitadelUserId: `z-${f.ownerUserId}`,
  ...scopeA,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status: 'active',
  grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.management)) as Map<Permission, Scope>,
});
const caller = {
  current: () => ({
    scope: scopeA,
    actor: { kind: 'user' as const, id: f.ownerUserId, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  // RLS-bypassing app role, as the quotation render test: the link reads documents outside a request scope.
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 8 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 1 });
  db = drizzle({ client: appPool });
  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-contract-render-'));
  const documents = new DocumentsService(
    db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  // The real policy of a contract version, as the worker module registers it.
  documents.registerOwner(new ContractVersionOwnerPolicy(db));
  const audit = new AuditService(db);
  sweeper = new ContractRenderSweeper(
    db,
    new TenantRunner(db, drizzle({ client: systemPool })),
    documents,
    audit,
    pdf,
    () => clockNow,
  );
  documentService = new ContractDocumentService(db, documents, caller, audit);

  const { rows } = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute<{ id: string }>(
      sql`INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name,
            status, layout, blocks, signature_block, published_at)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'contract', 'nda', 'Render NDA', 'published',
                  'banded', ${JSON.stringify(BLOCKS)}::jsonb,
                  ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb, now())
          RETURNING id`,
    ),
  );
  templateId = rows[0]!.id;
});

afterAll(async () => {
  await appPool?.end();
  await systemPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  pdf.htmlToPdf.mockReset();
  pdf.htmlToPdf.mockResolvedValue(PDF);
  // Versions an earlier test left waiting for a render are retired, so each sweep sees only this test's versions.
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(
      sql`UPDATE app.contract_versions SET status = 'discarded'
           WHERE status NOT IN ('draft', 'returned', 'discarded') AND render_state <> 'rendered'`,
    ),
  );
});

// ---------------------------------------------------------------------------------------- helpers

/**
 * An NDA contract of entity A with version 1, by SQL in one transaction (the current-version FK is deferred). At
 * 'approved' the version is moved out of draft as a submit does, with `renderState`.
 */
async function seedVersion(
  status: 'draft' | 'approved',
  renderState: 'none' | 'pending' = 'none',
): Promise<{ contractId: string; versionId: string }> {
  const seq = nextSeq++;
  const clauses = BLOCKS.map(({ key, title, body }) => ({ key, title, body }));
  const snapshot = {
    templateId,
    name: 'Render NDA',
    layout: 'banded',
    blocks: BLOCKS,
    signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
    takenAt: new Date().toISOString(),
  };
  return withTx(db, scopeA, systemActor('test'), async (tx) => {
    const { rows: c } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.contracts (tenant_id, organization_id, number, seq, fiscal_year, contract_type,
            customer_party_id, title, owner_user_id, created_by)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`CON-2083/84-${String(seq).padStart(5, '0')}`},
                  ${seq}, '2083/84', 'nda', ${f.customerPartyId}, 'Mutual NDA', ${f.ownerUserId}, ${f.ownerUserId})
          RETURNING id`,
    );
    const contractId = c[0]!.id;
    const { rows: v } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.contract_versions (tenant_id, organization_id, contract_id, version_no, status,
            template_id, template_snapshot, clauses, merged_values, created_by)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${contractId}, 1, 'draft', ${templateId},
                  ${JSON.stringify(snapshot)}::jsonb, ${JSON.stringify(clauses)}::jsonb, '{}'::jsonb,
                  ${f.ownerUserId})
          RETURNING id`,
    );
    const versionId = v[0]!.id;
    await tx.execute(
      sql`UPDATE app.contracts SET current_version_id = ${versionId} WHERE id = ${contractId}`,
    );
    if (status === 'approved') {
      await tx.execute(
        sql`UPDATE app.contract_versions
               SET status = 'approved', submitted_at = now(), approved_at = now(),
                   content_sha256 = sha256('content'::bytea), render_state = ${renderState}
             WHERE id = ${versionId}`,
      );
    }
    return { contractId, versionId };
  });
}

interface RenderRow {
  status: string;
  render_state: string;
  render_attempts: number;
  rendered_document_id: string | null;
  rendered_sha256: Buffer | null;
}
const renderRow = async (versionId: string): Promise<RenderRow> =>
  (
    await ownerPool.query<RenderRow>(
      `SELECT status, render_state, render_attempts, rendered_document_id, rendered_sha256
         FROM app.contract_versions WHERE id = $1`,
      [versionId],
    )
  ).rows[0]!;

async function refusal(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return { status: error.getStatus(), body: error.getResponse() };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

// ---------------------------------------------------------------------------------------- tests

describe('contract render', () => {
  it('R1 an approved version is rendered and its hash stored', async () => {
    const { versionId } = await seedVersion('approved');

    const result = await sweeper.sweep();

    expect(result.rendered).toBe(1);
    const row = await renderRow(versionId);
    expect(row.status).toBe('approved');
    expect(row.render_state).toBe('rendered');
    expect(row.render_attempts).toBe(0);
    expect(row.rendered_document_id).not.toBeNull();
    expect(row.rendered_sha256?.toString('hex')).toBe(PDF_SHA256);
    const { rows } = await ownerPool.query<{ owner_type: string; owner_id: string }>(
      'SELECT owner_type, owner_id FROM app.documents WHERE id = $1',
      [row.rendered_document_id],
    );
    expect(rows[0]).toEqual({ owner_type: CONTRACT_VERSION_OWNER_TYPE, owner_id: versionId });
    // The PDF is of the frozen clauses.
    const html = pdf.htmlToPdf.mock.calls[0]![0];
    expect(html).toContain('Secrecy');
    expect(html).toContain('Keep it secret.');
    renderedVersionId = versionId;
  });

  it('R5 a revise during the render keeps it; a claim taken over is left to the newer attempt', async () => {
    // A revise moves the old version to superseded (still renderable) while its PDF is being made.
    const revised = await seedVersion('approved');
    pdf.htmlToPdf.mockImplementationOnce(async () => {
      // In a tenant transaction: the audit trigger checks the tenant since 0312.
      await withTx(db, scopeA, systemActor('test'), (tx) =>
        tx.execute(
          sql`UPDATE app.contract_versions SET status = 'superseded', updated_at = now() + interval '1 minute'
               WHERE id = ${revised.versionId}`,
        ),
      );
      return PDF;
    });
    expect((await sweeper.sweep()).rendered).toBe(1);
    expect((await renderRow(revised.versionId)).render_state).toBe('rendered');

    // Another worker takes the claim over while this one renders: this attempt writes nothing.
    const takenOver = await seedVersion('approved');
    pdf.htmlToPdf.mockImplementationOnce(async () => {
      await withTx(db, scopeA, systemActor('test'), (tx) =>
        tx.execute(
          sql`UPDATE app.contract_versions SET render_claimed_at = now() + interval '1 hour'
               WHERE id = ${takenOver.versionId}`,
        ),
      );
      return PDF;
    });
    const result = await sweeper.sweep();
    expect(result).toMatchObject({ rendered: 0, failed: 0, skipped: 1 });
    expect(result.tenants.failed).toEqual([]);
    const row = await renderRow(takenOver.versionId);
    expect(row.render_state).toBe('pending');
    expect(row.render_attempts).toBe(0);

    // The same takeover, then this attempt's PDF call fails: it records no failure on the newer attempt.
    const takenThenFailed = await seedVersion('approved');
    pdf.htmlToPdf.mockImplementationOnce(async () => {
      await withTx(db, scopeA, systemActor('test'), (tx) =>
        tx.execute(
          sql`UPDATE app.contract_versions SET render_claimed_at = now() + interval '1 hour'
               WHERE id = ${takenThenFailed.versionId}`,
        ),
      );
      throw new Error('gotenberg down');
    });
    const failedAfter = await sweeper.sweep();
    expect(failedAfter).toMatchObject({ rendered: 0, failed: 0, skipped: 1 });
    expect(failedAfter.tenants.failed).toEqual([]);
    const after = await renderRow(takenThenFailed.versionId);
    expect(after.render_state).toBe('pending');
    expect(after.render_attempts).toBe(0);

    // Moved out of the renderable statuses while its PDF was being made (discarded here; returned is the same
    // check): the finished render does not attach to it.
    const returned = await seedVersion('approved');
    pdf.htmlToPdf.mockImplementationOnce(async () => {
      await withTx(db, scopeA, systemActor('test'), (tx) =>
        tx.execute(
          sql`UPDATE app.contract_versions SET status = 'discarded' WHERE id = ${returned.versionId}`,
        ),
      );
      return PDF;
    });
    expect(await sweeper.sweep()).toMatchObject({ rendered: 0, skipped: 1 });
    const returnedRow = await renderRow(returned.versionId);
    expect(returnedRow.render_state).toBe('pending');
    expect(returnedRow.rendered_document_id).toBeNull();
  });

  it('R2 a draft is not rendered and a rendered version is not rendered twice', async () => {
    const draft = await seedVersion('draft');
    const approved = await seedVersion('approved');

    await sweeper.sweep();
    await sweeper.sweep();

    // Only the new approved version was rendered, once; R1's rendered version and the draft were not.
    expect(pdf.htmlToPdf).toHaveBeenCalledTimes(1);
    expect((await renderRow(approved.versionId)).render_state).toBe('rendered');
    expect((await renderRow(draft.versionId)).render_state).toBe('none');
    const { rows } = await ownerPool.query<{ n: string }>(
      'SELECT count(*) AS n FROM app.documents WHERE owner_type = $1 AND owner_id = $2',
      [CONTRACT_VERSION_OWNER_TYPE, approved.versionId],
    );
    expect(rows[0]!.n).toBe('1');
  });

  it('R3 failures are counted and the last one is audited', async () => {
    pdf.htmlToPdf.mockRejectedValue(new Error('chromium crashed'));
    const { contractId, versionId } = await seedVersion('approved');

    for (let attempt = 1; attempt <= MAX_RENDER_ATTEMPTS; attempt += 1) {
      const result = await sweeper.sweep();
      expect(result.failed).toBe(1);
      expect((await renderRow(versionId)).render_attempts).toBe(attempt);
      // Move past the pause this attempt count calls for (none after the last).
      clockNow = new Date(clockNow.getTime() + (nextRetryPauseMs(attempt) ?? 0) + 1_000);
    }

    const row = await renderRow(versionId);
    expect(row.render_state).toBe('failed');
    expect(row.render_attempts).toBe(MAX_RENDER_ATTEMPTS);
    expect(row.rendered_document_id).toBeNull();
    const { rows } = await ownerPool.query<{ n: string }>(
      `SELECT count(*) AS n FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_id = $2 AND action = 'contract_version.pdf_render_failed'`,
      [f.tenantId, versionId],
    );
    expect(rows[0]!.n).toBe('1');

    const unavailable = await refusal(documentService.link(contractId, versionId));
    expect(unavailable.status).toBe(503);
    expect(unavailable.body).toMatchObject({ code: 'contract_pdf_unavailable' });

    const retryKey = randomUUID();
    expect(await documentService.retry(contractId, versionId, retryKey)).toEqual({
      state: 'queued',
    });
    const requeued = await renderRow(versionId);
    expect(requeued.render_state).toBe('none');
    expect(requeued.render_attempts).toBe(0);
    // A lost 202 retried with the same key answers the same 202.
    expect(await documentService.retry(contractId, versionId, retryKey)).toEqual({
      state: 'queued',
    });

    const again = await refusal(documentService.retry(contractId, versionId, randomUUID()));
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'contract_pdf_retry_not_needed' });
  });

  it('R4 the download link needs a rendered clean file', async () => {
    const pending = await seedVersion('approved', 'pending');
    const notReady = await refusal(documentService.link(pending.contractId, pending.versionId));
    expect(notReady.status).toBe(409);
    expect(notReady.body).toMatchObject({ code: 'contract_pdf_not_ready' });

    expect(renderedVersionId).not.toBe('');
    const { rows } = await ownerPool.query<{ contract_id: string }>(
      'SELECT contract_id FROM app.contract_versions WHERE id = $1',
      [renderedVersionId],
    );
    const link = await documentService.link(rows[0]!.contract_id, renderedVersionId);
    expect(link.url.length).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(link.expiresAt))).toBe(false);
  });
});
