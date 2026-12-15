import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  SalesOrderDetailSchema,
  type EvidencePolicy,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createPortalUser } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { UnprocessableEntityException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { DocumentsService, type GeneratedFile } from '../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../platform/documents/storage.adapter';
import type { NotifyService } from '../../platform/notify/notify.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { OpportunitiesService } from '../opportunities/opportunities.service';
import { QuotationOutcomeService } from '../quotations/outcome/quotation-outcome.service';
import { PortalRespondService } from '../portal/portal-respond.service';
import { DrizzlePortalRespondStore } from '../portal/portal.store';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';
import {
  CONTRACT_VERSION_OWNER_TYPE,
  ContractVersionOwnerPolicy,
} from '../contracts/contract-document.policy';
import { LedgerService } from '../ledger/ledger.service';
import { SalesOrdersService } from './sales-orders.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const NOW = new Date('2026-11-10T06:00:00Z');
const SIGNED = { acceptedByName: 'Ram Thapa', confirm: true };
const PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  Buffer.alloc(200, 0x20),
]);

interface AcceptedQuotation {
  quotationId: string;
  versionId: string;
  orderId: string;
}

interface ContractVersion {
  contractId: string;
  versionId: string;
}

class MemoryLinkStore implements LinkStore {
  private readonly keys = new Set<string>();

  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let pool: Pool;
let ownerPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scope: TxScope;
let audit: AuditService;
let settings: SettingsService;
let documents: DocumentsService;
let storageRoot: string;
let respond: PortalRespondService;
let salesOrders: SalesOrdersService;
let portalPrincipal: Principal;
let portalActor: Actor;
let fixedPriceTemplateId: string;
let opportunitySequence = 1;
let contractSequence = 1;

const notify = {
  notifyUser: vi.fn(() => Promise.resolve()),
  notifyRole: vi.fn(() => Promise.resolve()),
  nudge: vi.fn(() => Promise.resolve()),
};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: pool });
  fixture = await seedQuotationFixture(db);
  scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };

  audit = new AuditService(db);
  settings = new SettingsService(db);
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
  const idpOrgId = idpOrg.rows[0]?.id;
  if (idpOrgId === undefined) throw new Error('expected the seeded customer identity organization');
  const portalUser = await createPortalUser(pool, { tenantId: fixture.tenantId, idpOrgId });
  portalPrincipal = {
    userId: portalUser.userId,
    zitadelUserId: `c17-order-${portalUser.userId}`,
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
  portalActor = {
    kind: 'user',
    id: portalUser.userId,
    correlationId: `c17-order-${randomUUID()}`,
  };
  respond = new PortalRespondService(
    db,
    { current: () => portalPrincipal },
    { current: () => portalActor },
    new DrizzlePortalRespondStore(),
    outcomes,
    notify as unknown as NotifyService,
    () => NOW,
  );

  const salesPrincipal: Principal = {
    userId: fixture.ownerUserId,
    zitadelUserId: `c17-accountant-${fixture.ownerUserId}`,
    tenantId: fixture.tenantId,
    organizationId: fixture.entityId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: ['accountant'],
    departmentId: null,
    status: 'active',
    grants: grantsOf('accountant'),
  };
  const staffActor: Actor = {
    kind: 'user',
    id: fixture.ownerUserId,
    correlationId: `c17-order-${randomUUID()}`,
  };
  salesOrders = new SalesOrdersService(
    db,
    settings,
    new NumberingService(),
    audit,
    new LedgerService(),
    { current: () => ({ scope, actor: staffActor, principal: salesPrincipal }) },
    () => NOW,
  );

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-sales-order-contract-'));
  documents = new DocumentsService(
    db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(SECRET, new MemoryLinkStore(), () => NOW.getTime()),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  documents.registerOwner(new ContractVersionOwnerPolicy(db));
  fixedPriceTemplateId = await createContractTemplate();
});

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

describe('sales-order contract evidence (C17)', () => {
  it('O1 a portal acceptance waits without a signed contract', async () => {
    await setPolicy('contract');
    const accepted = await acceptedQuotation();
    const detail = SalesOrderDetailSchema.parse(await salesOrders.detail(accepted.orderId));
    expect(detail.draft?.blocker).toBe('evidence_not_confirmed');
    expect(detail.can?.confirm).toBe(false);
    expect(await statusOf(confirm(accepted))).toEqual({
      status: 422,
      code: 'evidence_not_confirmed',
    });
  });

  it('O2 a signed contract lets the order confirm with no uploaded file', async () => {
    await setPolicy('contract');
    const accepted = await acceptedQuotation();
    const contract = await signedContract(accepted);

    const detail = SalesOrderDetailSchema.parse(await salesOrders.detail(accepted.orderId));
    expect(detail.draft?.blocker).toBeNull();
    expect(detail.draft?.evidenceStatus).toBe('confirmed');
    expect(detail.draft?.missing).toEqual([]);
    expect(detail.can?.confirm).toBe(true);

    const confirmed = await confirm(accepted, `c17-order-confirm-${randomUUID()}`);
    expect(confirmed.order.status).toBe('confirmed');
    expect(await confirm(accepted, `c17-order-repeat-${randomUUID()}`)).toMatchObject({
      order: { id: accepted.orderId, status: 'confirmed' },
    });
    const evidence = await pool.query<{
      evidence_kind: string;
      document_id: string;
      created_by: string | null;
    }>(
      'SELECT evidence_kind, document_id, created_by FROM app.sales_order_evidence WHERE sales_order_id = $1',
      [accepted.orderId],
    );
    expect(evidence.rows).toEqual([
      { evidence_kind: 'contract', document_id: contract.documentId, created_by: null },
    ]);
    expect(await contractSalesOrder(contract.contractId)).toBe(accepted.orderId);
    expect(await auditCount(contract.contractId, 'contract.evidence_filed')).toBe(1);
    expect(await salesOrderConfirmedContract(accepted.orderId)).toBe(contract.contractId);
  });

  it('O3 policy both still needs the purchase order', async () => {
    await setPolicy('both');
    const accepted = await acceptedQuotation();
    await signedContract(accepted);
    const detail = SalesOrderDetailSchema.parse(await salesOrders.detail(accepted.orderId));
    expect(detail.draft?.blocker).toBe('evidence_not_confirmed');
    expect(detail.draft?.missing).toEqual(['purchase_order']);
  });

  it('O4 the order detail names the contract', async () => {
    await setPolicy('signed_quote');
    const withContract = await acceptedQuotation();
    const draft = await approvedContract(withContract);
    const detail = SalesOrderDetailSchema.parse(await salesOrders.detail(withContract.orderId));
    expect(detail.contract).toEqual({
      id: draft.contractId,
      number: draft.number,
      status: 'draft',
    });

    const withoutContract = await acceptedQuotation();
    expect((await salesOrders.detail(withoutContract.orderId)).contract).toBeNull();

    const cancelled = await acceptedQuotation();
    const cancelledContract = await approvedContract(cancelled);
    await withTx(db, scope, systemActor('c17-cancel-contract-fixture'), (tx) =>
      tx.execute(
        sql`UPDATE app.contracts SET status = 'cancelled' WHERE id = ${cancelledContract.contractId}::uuid`,
      ),
    );
    expect((await salesOrders.detail(cancelled.orderId)).contract).toBeNull();
  });
});

async function createContractTemplate(): Promise<string> {
  const result = await withTx(db, scope, systemActor('c17-test-seed'), (tx) =>
    tx.execute<{ id: string }>(sql`
      INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name,
          status, layout, blocks, signature_block, is_default, published_at)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'contract', 'fixed_price',
          ${`C17 fixed price ${randomUUID().slice(0, 8)}`}, 'published', 'banded', '[]'::jsonb,
          ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb, true, ${NOW})
      RETURNING id
    `),
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('expected the contract template to be created');
  return id;
}

async function acceptedQuotation(): Promise<AcceptedQuotation> {
  const opportunityId = randomUUID();
  const quotationId = randomUUID();
  const versionId = randomUUID();
  const quotationNumber = `QT-C17-${randomUUID().slice(0, 8)}`;

  await withTx(db, scope, systemActor('c17-test-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.opportunities (id, tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
      VALUES (${opportunityId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
          ${`DEAL-C17-${opportunitySequence++}`}, 'C17 contract evidence', ${fixture.customerPartyId}::uuid,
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
      VALUES (${versionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
          ${quotationId}::uuid, 1, 'NPR', '2026-11-09', '2026-12-09', 'C17 contract test', '2 weeks',
          ${JSON.stringify([{ label: 'Advance', percent: '100' }])}::jsonb, 1000, 0, 1000, 130, 1130)
    `);
    await tx.execute(sql`
      INSERT INTO app.quotation_lines
        (tenant_id, organization_id, version_id, line_no, description, uom, quantity, unit_price, tax_code_id,
         gross, discount_alloc, taxable)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${versionId}::uuid,
          1, 'C17 service', 'lot', 1, 1000, ${fixture.taxCodeVat13Id}::uuid, 1000, 0, 1000)
    `);
    await tx.execute(sql`
      INSERT INTO app.quotation_tax_summary
        (tenant_id, organization_id, version_id, tax_code_id, label, rate, base, tax)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${versionId}::uuid,
          ${fixture.taxCodeVat13Id}::uuid, 'VAT', 13, 1000, 130)
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions
         SET status = 'submitted', submitted_at = ${NOW}, fx_rate = 1, amount_npr = total,
             npr_taxable_amount = taxable_amount, content_sha256 = decode(repeat('ab', 32), 'hex'),
             snapshot_sha256 = decode(repeat('ab', 32), 'hex')
       WHERE id = ${versionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions SET status = 'approved', approved_at = ${NOW}
       WHERE id = ${versionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions SET status = 'sent', sent_at = ${NOW}
       WHERE id = ${versionId}::uuid
    `);
  });

  await respond.accept(versionId, `accept-${randomUUID()}`, SIGNED);
  const result = await pool.query<{ id: string }>(
    "SELECT id FROM app.sales_orders WHERE quotation_id = $1 AND status <> 'cancelled'",
    [quotationId],
  );
  const orderId = result.rows[0]?.id;
  if (orderId === undefined)
    throw new Error('expected portal acceptance to create a draft sales order');
  return { quotationId, versionId, orderId };
}

async function approvedContract(
  accepted: AcceptedQuotation,
): Promise<ContractVersion & { number: string }> {
  const contractId = randomUUID();
  const versionId = randomUUID();
  const number = `CON-C17-${randomUUID().slice(0, 8)}`;

  await withTx(db, scope, systemActor('c17-test-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.contracts
        (id, tenant_id, organization_id, number, seq, fiscal_year, contract_type, customer_party_id, quotation_id,
         title, owner_user_id, created_by)
      VALUES (${contractId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${number},
          ${contractSequence++}, '2083/84', 'fixed_price', ${fixture.customerPartyId}::uuid,
          ${accepted.quotationId}::uuid, 'C17 order contract', ${fixture.ownerUserId}::uuid,
          ${fixture.ownerUserId}::uuid)
    `);
    await tx.execute(sql`
      INSERT INTO app.contract_versions
        (id, tenant_id, organization_id, contract_id, version_no, quotation_version_id, template_id,
         template_snapshot, clauses, merged_values, currency, amount, amount_npr, created_by)
      VALUES (${versionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${contractId}::uuid,
          1, ${accepted.versionId}::uuid, ${fixedPriceTemplateId}::uuid,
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
  return { contractId, versionId, number };
}

async function signedContract(
  accepted: AcceptedQuotation,
): Promise<ContractVersion & { documentId: string }> {
  const contract = await approvedContract(accepted);
  const actor = systemActor('contract-signing-test');
  await withTx(db, scope, actor, (tx) =>
    tx.execute(sql`
      UPDATE app.contract_versions
         SET status = 'signed', signed_at = ${NOW}, signed_via = 'upload', version = version + 1
       WHERE id = ${contract.versionId}::uuid
    `),
  );
  const file: GeneratedFile = {
    filename: `signed-${contract.versionId}.pdf`,
    declaredMime: 'application/pdf',
    bytes: PDF,
  };
  const created = await withTx(db, scope, actor, (tx) =>
    documents.createGenerated(
      tx,
      { ownerType: CONTRACT_VERSION_OWNER_TYPE, ownerId: contract.versionId },
      file,
    ),
  );
  await documents.receiveGenerated(created, file, { scope, actor });
  await withTx(db, scope, actor, (tx) =>
    tx.execute(sql`
      UPDATE app.contract_versions SET signed_copy_document_id = ${created.documentId}::uuid
       WHERE id = ${contract.versionId}::uuid
    `),
  );
  return {
    contractId: contract.contractId,
    versionId: contract.versionId,
    documentId: created.documentId,
  };
}

async function setPolicy(policy: EvidencePolicy): Promise<void> {
  await withTx(db, scope, systemActor('c17-policy-fixture'), (tx) =>
    settings.set(tx, 'sales.evidence_policy', policy),
  );
}

function confirm(accepted: AcceptedQuotation, key = `c17-confirm-${randomUUID()}`) {
  return salesOrders.confirmFromQuotation(
    { quotationVersionId: accepted.versionId, evidenceDocumentIds: [] },
    key,
  );
}

async function contractSalesOrder(contractId: string): Promise<string | null> {
  const result = await pool.query<{ sales_order_id: string | null }>(
    'SELECT sales_order_id FROM app.contracts WHERE id = $1',
    [contractId],
  );
  return result.rows[0]?.sales_order_id ?? null;
}

async function auditCount(entityId: string, action: string): Promise<number> {
  const result = await ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(result.rows[0]?.count ?? '0');
}

async function salesOrderConfirmedContract(orderId: string): Promise<string | null> {
  const result = await ownerPool.query<{ contract_id: string | null }>(
    `SELECT after->>'contractId' AS contract_id FROM audit.audit_events
      WHERE entity_type = 'sales_orders' AND entity_id = $1 AND action = 'sales_order.confirmed'`,
    [orderId],
  );
  return result.rows[0]?.contract_id ?? null;
}

async function statusOf(
  promise: Promise<unknown>,
): Promise<{ status: number; code: string | undefined }> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof UnprocessableEntityException)) throw error;
    const response = error.getResponse();
    const code =
      typeof response === 'object' && response !== null && 'code' in response
        ? String(response.code)
        : undefined;
    return { status: error.getStatus(), code };
  }
  throw new Error('expected confirm to reject');
}
