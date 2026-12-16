import 'reflect-metadata';

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_TEMPLATE_SIGNATURE_BLOCK } from '@bos/contracts';
import { createPortalUser } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { kathmanduDateString } from '@bos/locale';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import {
  DocumentsService,
  type GeneratedFile,
} from '../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { OpportunitiesService } from '../../opportunities/opportunities.service';
import { QuotationOutcomeService } from '../../quotations/outcome/quotation-outcome.service';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import {
  CONTRACT_VERSION_OWNER_TYPE,
  ContractVersionOwnerPolicy,
} from '../contract-document.policy';
import { ProjectsLifecycleService } from '../../projects/projects-lifecycle.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { PortalRespondService } from '../../portal/portal-respond.service';
import { DrizzlePortalRespondStore } from '../../portal/portal.store';
import { ContractLinksService } from './contract-links.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const NOW = new Date('2026-11-10T06:00:00Z');
const SIGNED = { acceptedByName: 'Ram Thapa', confirm: true };
const PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  Buffer.alloc(200, 0x20),
]);

class MemoryLinkStore implements LinkStore {
  private readonly keys = new Set<string>();

  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

interface AcceptedQuotation {
  quotationId: string;
  versionId: string;
  orderId: string;
}

interface SignedVersion {
  contractId: string;
  versionId: string;
  documentId: string;
}

let testDb: TestDatabase;
let pool: Pool;
let ownerPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scope: TxScope;
let audit: AuditService;
let documents: DocumentsService;
let storageRoot: string;
let fixedPriceTemplateId: string;
let ndaTemplateId: string;
let principal: Principal;
let respond: PortalRespondService;
let links: ContractLinksService;
let lifecycle: ProjectsLifecycleService;
let opportunitySequence = 1;
let contractSequence = 1;

const notify = {
  notifyUser: vi.fn(() => Promise.resolve()),
  notifyRole: vi.fn(() => Promise.resolve()),
  nudge: vi.fn(() => Promise.resolve()),
};

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('expected a row');
  return row;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: pool });
  fixture = await seedQuotationFixture(db);
  scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };

  audit = new AuditService(db);
  const settings = new SettingsService(db);
  const opportunities = new OpportunitiesService(db, {} as never, audit, {} as never, {} as never);
  const outcomes = new QuotationOutcomeService(
    settings,
    opportunities,
    notify as unknown as NotifyService,
    audit,
    () => NOW,
  );

  const idpOrg = await pool.query<{ id: string }>(
    'SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND party_id = $2',
    [fixture.tenantId, fixture.customerPartyId],
  );
  const idpOrgId = first(idpOrg.rows).id;
  const portalUser = await createPortalUser(pool, {
    tenantId: fixture.tenantId,
    idpOrgId,
  });
  principal = {
    userId: portalUser.userId,
    zitadelUserId: `c17-${portalUser.userId}`,
    tenantId: fixture.tenantId,
    organizationId: fixture.entityId,
    orgKind: 'customer',
    partyId: fixture.customerPartyId,
    idpOrgId,
    roles: ['customer_user'],
    departmentId: null,
    status: 'active',
    grants: new Map([
      ['portal.quotation.read', 'customer_org'],
      ['portal.quotation.respond', 'customer_org'],
    ]),
  };
  const actor: Actor = {
    kind: 'user',
    id: portalUser.userId,
    correlationId: `c17-${randomUUID()}`,
  };
  respond = new PortalRespondService(
    db,
    { current: () => principal },
    { current: () => actor },
    new DrizzlePortalRespondStore(),
    outcomes,
    notify as unknown as NotifyService,
    () => NOW,
  );

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-contract-links-'));
  documents = new DocumentsService(
    db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(SECRET, new MemoryLinkStore(), () => NOW.getTime()),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  documents.registerOwner(new ContractVersionOwnerPolicy(db));
  links = new ContractLinksService(audit);
  lifecycle = new ProjectsLifecycleService(
    db,
    audit,
    new NumberingService(),
    {} as never,
    notify as never,
  );
  fixedPriceTemplateId = await createContractTemplate('fixed_price');
  ndaTemplateId = await createContractTemplate('nda');
});

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

describe('ContractLinksService on a real database', () => {
  it('files the signed copy on the live order once', async () => {
    const accepted = await acceptedQuotation();
    const signed = await signedVersion(accepted, { via: 'upload' });
    const input = {
      contractId: signed.contractId,
      versionId: signed.versionId,
      documentId: signed.documentId,
      signedVia: 'upload' as const,
      requestId: null,
    };

    await expect(onVersionSigned(input)).resolves.toEqual({ evidenceFiled: true });
    await expect(onVersionSigned(input)).resolves.toEqual({ evidenceFiled: false });

    const evidence = await pool.query<{
      evidence_kind: string;
      document_id: string;
      created_by: string | null;
    }>(
      'SELECT evidence_kind, document_id, created_by FROM app.sales_order_evidence WHERE sales_order_id = $1',
      [accepted.orderId],
    );
    expect(evidence.rows).toEqual([
      { evidence_kind: 'contract', document_id: signed.documentId, created_by: null },
    ]);
    const contract = await pool.query<{ sales_order_id: string | null }>(
      'SELECT sales_order_id FROM app.contracts WHERE id = $1',
      [signed.contractId],
    );
    expect(first(contract.rows).sales_order_id).toBe(accepted.orderId);
    expect(await auditCount(signed.contractId, 'contract.evidence_filed')).toBe(1);
  });

  it('starts the contract by its dates', async () => {
    const today = kathmanduDateString(new Date());
    const [noDatesWorld, futureWorld, endedWorld] = await Promise.all([
      acceptedQuotation(),
      acceptedQuotation(),
      acceptedQuotation(),
    ]);
    const [noDates, future, ended] = await Promise.all([
      signedVersion(noDatesWorld, { via: 'upload' }),
      signedVersion(futureWorld, { via: 'in_app', effectiveFrom: addDays(today, 10) }),
      signedVersion(endedWorld, { via: 'upload', effectiveTo: addDays(today, -1) }),
    ]);

    await onVersionSigned({ ...signedInput(noDates), signedVia: 'upload' });
    await onVersionSigned({ ...signedInput(future), signedVia: 'in_app' });
    await onVersionSigned({ ...signedInput(ended), signedVia: 'upload' });

    expect(await contractStatus(noDates.contractId)).toBe('active');
    expect(await contractStatus(future.contractId)).toBe('draft');
    expect(await contractStatus(ended.contractId)).toBe('expired');
    expect(await auditCount(noDates.contractId, 'contract.activated')).toBe(1);
    expect(await auditCount(future.contractId, 'contract.activated')).toBe(0);
    expect(await auditCount(ended.contractId, 'contract.expired')).toBe(1);
  });

  it('files nothing without a live order or a quotation', async () => {
    const accepted = await acceptedQuotation();
    const signed = await signedVersion(accepted, { via: 'upload' });
    await withTx(db, scope, systemActor('c17-test-seed'), (tx) =>
      tx.execute(sql`
        UPDATE app.sales_orders
           SET status = 'cancelled', cancelled_at = ${NOW}, cancel_reason = 'C17 test', version = version + 1
         WHERE id = ${accepted.orderId}::uuid
      `),
    );

    await expect(onVersionSigned({ ...signedInput(signed), signedVia: 'upload' })).resolves.toEqual(
      {
        evidenceFiled: false,
      },
    );
    expect(await evidenceCount(accepted.orderId)).toBe(0);
    expect(await contractSalesOrder(signed.contractId)).toBeNull();

    const nda = await signedNdaVersion();
    await expect(onVersionSigned({ ...signedInput(nda), signedVia: 'upload' })).resolves.toEqual({
      evidenceFiled: false,
    });
    expect(await contractSalesOrder(nda.contractId)).toBeNull();
  });

  it("links the order's project", async () => {
    const accepted = await acceptedQuotation();
    const signed = await signedVersion(accepted, { via: 'upload' });
    await withTx(db, scope, systemActor('c17-test-seed'), (tx) =>
      tx.execute(sql`
        UPDATE app.sales_orders
           SET status = 'confirmed', number = ${`SO-C17-${randomUUID().slice(0, 8)}`}, seq = ${contractSequence++},
               fiscal_year = '2083/84', confirmed_at = ${NOW}, confirmed_by = ${fixture.ownerUserId}::uuid,
               version = version + 1
         WHERE id = ${accepted.orderId}::uuid
      `),
    );
    const actor = systemActor('test');
    const project = await withTx(db, scope, actor, (tx) =>
      lifecycle.createProjectRows(tx, scope, actor, {
        name: 'C17 order project',
        type: 'software',
        origin: 'manual',
        manualReason: 'Integration test fixture',
        customerPartyId: fixture.customerPartyId,
        salesOrderId: accepted.orderId,
        projectManagerUserId: fixture.ownerUserId,
      }),
    );

    await onVersionSigned({ ...signedInput(signed), signedVia: 'upload' });
    await onVersionSigned({ ...signedInput(signed), signedVia: 'upload' });

    expect(await projectContract(project.id)).toBe(signed.contractId);
    expect(await contractProject(signed.contractId)).toBe(project.id);
  });

  it('executedCopyFor answers the signed copy', async () => {
    const accepted = await acceptedQuotation();
    const signed = await signedVersion(accepted, { via: 'upload' });

    await expect(executedCopyFor(accepted.orderId)).resolves.toBeNull();
    await onVersionSigned({ ...signedInput(signed), signedVia: 'upload' });
    const copy = await executedCopyFor(accepted.orderId);
    expect(copy).toEqual({
      contractId: signed.contractId,
      contractNumber: copy?.contractNumber,
      documentId: signed.documentId,
      sha256Hex: createHash('sha256').update(PDF).digest('hex'),
    });
    expect(copy?.contractNumber).toMatch(/^CON-C17-/);
  });
});

async function createContractTemplate(contractType: 'fixed_price' | 'nda'): Promise<string> {
  const result = await withTx(db, scope, systemActor('c17-test-seed'), (tx) =>
    tx.execute<{ id: string }>(sql`
      INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name,
          status, layout, blocks, signature_block, is_default, published_at)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'contract', ${contractType},
          ${`C17 ${contractType} ${randomUUID().slice(0, 8)}`}, 'published', 'banded', '[]'::jsonb,
          ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb, true, ${NOW})
      RETURNING id
    `),
  );
  return first(result.rows).id;
}

async function acceptedQuotation(): Promise<AcceptedQuotation> {
  const opportunityId = randomUUID();
  const quotationId = randomUUID();
  const quotationVersionId = randomUUID();
  const quotationNumber = `QT-C17-${randomUUID().slice(0, 8)}`;
  const taxCodeId = fixture.taxCodeVat13Id;

  await withTx(db, scope, systemActor('c17-test-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.opportunities (id, tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
      VALUES (${opportunityId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
          ${`DEAL-C17-${opportunitySequence++}`}, 'C17 signed contract', ${fixture.customerPartyId}::uuid,
          ${fixture.ownerUserId}::uuid, 'quotation_sent')
    `);
    await tx.execute(sql`
      INSERT INTO app.quotations (id, tenant_id, organization_id, number, customer_party_id, opportunity_id)
      VALUES (${quotationId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
          ${quotationNumber}, ${fixture.customerPartyId}::uuid, ${opportunityId}::uuid)
    `);
    await tx.execute(sql`
      INSERT INTO app.quotation_versions
        (id, tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until, scope,
         delivery_timeline, payment_schedule, subtotal, discount_amount, taxable_amount, tax_amount, total)
      VALUES (${quotationVersionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
          ${quotationId}::uuid, 1, 'NPR', '2026-11-09', '2026-12-09', 'C17 test scope', '2 weeks',
          ${JSON.stringify([{ label: 'Advance', percent: '100' }])}::jsonb, 1000, 0, 1000, 130, 1130)
    `);
    await tx.execute(sql`
      INSERT INTO app.quotation_lines
        (tenant_id, organization_id, version_id, line_no, description, uom, quantity, unit_price, tax_code_id,
         gross, discount_alloc, taxable)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${quotationVersionId}::uuid,
          1, 'C17 service', 'lot', 1, 1000, ${taxCodeId}::uuid, 1000, 0, 1000)
    `);
    await tx.execute(sql`
      INSERT INTO app.quotation_tax_summary
        (tenant_id, organization_id, version_id, tax_code_id, label, rate, base, tax)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${quotationVersionId}::uuid,
          ${taxCodeId}::uuid, 'VAT', 13, 1000, 130)
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions
         SET status = 'submitted', submitted_at = ${NOW}, fx_rate = 1, amount_npr = total,
             npr_taxable_amount = taxable_amount, content_sha256 = decode(repeat('ab', 32), 'hex'),
             snapshot_sha256 = decode(repeat('ab', 32), 'hex')
       WHERE id = ${quotationVersionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions SET status = 'approved', approved_at = ${NOW}
       WHERE id = ${quotationVersionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions SET status = 'sent', sent_at = ${NOW}
       WHERE id = ${quotationVersionId}::uuid
    `);
  });

  await respond.accept(quotationVersionId, `accept-${randomUUID()}`, SIGNED);
  const orderResult = await pool.query<{ id: string }>(
    "SELECT id FROM app.sales_orders WHERE quotation_id = $1 AND status <> 'cancelled'",
    [quotationId],
  );
  return { quotationId, versionId: quotationVersionId, orderId: first(orderResult.rows).id };
}

async function approvedVersion(
  world: AcceptedQuotation | null,
  contractType: 'fixed_price' | 'nda' = 'fixed_price',
): Promise<{ contractId: string; versionId: string }> {
  const contractId = randomUUID();
  const versionId = randomUUID();
  const templateId = contractType === 'nda' ? ndaTemplateId : fixedPriceTemplateId;
  const contractNumber = `CON-C17-${randomUUID().slice(0, 8)}`;

  await withTx(db, scope, systemActor('c17-test-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.contracts
        (id, tenant_id, organization_id, number, seq, fiscal_year, contract_type, customer_party_id, quotation_id,
         title, owner_user_id, created_by)
      VALUES (${contractId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${contractNumber},
          ${contractSequence++}, '2083/84', ${contractType}, ${fixture.customerPartyId}::uuid,
          ${world?.quotationId ?? null}::uuid, 'C17 Contract', ${fixture.ownerUserId}::uuid,
          ${fixture.ownerUserId}::uuid)
    `);
    await tx.execute(sql`
      INSERT INTO app.contract_versions
        (id, tenant_id, organization_id, contract_id, version_no, quotation_version_id, template_id,
         template_snapshot, clauses, merged_values, currency, amount, amount_npr, created_by)
      VALUES (${versionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${contractId}::uuid,
          1, ${world?.versionId ?? null}::uuid, ${templateId}::uuid,
          ${JSON.stringify({ template: 'C17 test' })}::jsonb, '[]'::jsonb, '{}'::jsonb, 'NPR', 1000, 1000,
          ${fixture.ownerUserId}::uuid)
    `);
    await tx.execute(sql`
      UPDATE app.contract_versions SET status = 'approved', approved_at = ${NOW}
       WHERE id = ${versionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.contracts SET current_version_id = ${versionId}::uuid
       WHERE id = ${contractId}::uuid
    `);
  });
  return { contractId, versionId };
}

async function signedVersion(
  world: AcceptedQuotation,
  opts: {
    via: 'upload' | 'in_app';
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
  },
): Promise<SignedVersion> {
  const approved = await approvedVersion(world);
  return signedCopy(approved, opts);
}

async function signedNdaVersion(): Promise<SignedVersion> {
  return signedCopy(await approvedVersion(null, 'nda'), { via: 'upload' });
}

async function signedCopy(
  approved: { contractId: string; versionId: string },
  opts: {
    via: 'upload' | 'in_app';
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
  },
): Promise<SignedVersion> {
  const actor = systemActor('contract-signing-test');
  await withTx(db, scope, actor, async (tx) => {
    await tx.execute(sql`
      UPDATE app.contracts
         SET effective_from = ${opts.effectiveFrom ?? null}::date,
             effective_to = ${opts.effectiveTo ?? null}::date
       WHERE id = ${approved.contractId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.contract_versions
         SET status = 'signed', signed_at = ${NOW}, signed_via = ${opts.via}, version = version + 1
       WHERE id = ${approved.versionId}::uuid
    `);
  });

  const file: GeneratedFile = {
    filename: `signed-${approved.versionId}.pdf`,
    declaredMime: 'application/pdf',
    bytes: PDF,
  };
  const created = await withTx(db, scope, actor, (tx) =>
    documents.createGenerated(
      tx,
      { ownerType: CONTRACT_VERSION_OWNER_TYPE, ownerId: approved.versionId },
      file,
    ),
  );
  await documents.receiveGenerated(created, file, { scope, actor });
  await withTx(db, scope, actor, (tx) =>
    tx.execute(sql`
      UPDATE app.contract_versions SET signed_copy_document_id = ${created.documentId}::uuid
       WHERE id = ${approved.versionId}::uuid
    `),
  );
  return { ...approved, documentId: created.documentId };
}

function signedInput(signed: SignedVersion) {
  return {
    contractId: signed.contractId,
    versionId: signed.versionId,
    documentId: signed.documentId,
    requestId: null,
  };
}

function onVersionSigned(
  input: ReturnType<typeof signedInput> & { signedVia: 'upload' | 'in_app' },
) {
  const actor = systemActor('contract-signing-test');
  return withTx(db, scope, actor, (tx) => links.onVersionSigned(tx, scope, actor, input));
}

function executedCopyFor(salesOrderId: string) {
  return withTx(db, scope, systemActor('c17-test-read'), (tx) =>
    links.executedCopyFor(tx, scope, salesOrderId),
  );
}

async function auditCount(entityId: string, action: string): Promise<number> {
  const result = await ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(first(result.rows).count);
}

function addDays(day: string, days: number): string {
  const moved = new Date(`${day}T00:00:00.000Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

async function contractStatus(contractId: string): Promise<string> {
  const result = await pool.query<{ status: string }>(
    'SELECT status FROM app.contracts WHERE id = $1',
    [contractId],
  );
  return first(result.rows).status;
}

async function contractSalesOrder(contractId: string): Promise<string | null> {
  const result = await pool.query<{ sales_order_id: string | null }>(
    'SELECT sales_order_id FROM app.contracts WHERE id = $1',
    [contractId],
  );
  return first(result.rows).sales_order_id;
}

async function evidenceCount(salesOrderId: string): Promise<number> {
  const result = await pool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM app.sales_order_evidence WHERE sales_order_id = $1',
    [salesOrderId],
  );
  return Number(first(result.rows).count);
}

async function contractProject(contractId: string): Promise<string | null> {
  const result = await pool.query<{ project_id: string | null }>(
    'SELECT project_id FROM app.contracts WHERE id = $1',
    [contractId],
  );
  return first(result.rows).project_id;
}

async function projectContract(projectId: string): Promise<string | null> {
  const result = await pool.query<{ contract_id: string | null }>(
    'SELECT contract_id FROM app.projects WHERE id = $1',
    [projectId],
  );
  return first(result.rows).contract_id;
}
