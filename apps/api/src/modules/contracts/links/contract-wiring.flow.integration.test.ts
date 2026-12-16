import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  HANDOVER_CHECKLIST_ITEMS,
  type Permission,
  type RoleKey,
  type Scope,
  type HandoverChecklistEntry,
} from '@bos/contracts';
import { createPortalUser, createStaffUser } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { RoleCache } from '../../../platform/authz/role-cache';
import { systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import {
  DocumentsService,
  type GeneratedFile,
} from '../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { OpportunitiesService } from '../../opportunities/opportunities.service';
import { QuotationOutcomeService } from '../../quotations/outcome/quotation-outcome.service';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import { ContractsService } from '../contracts.service';
import {
  CONTRACT_VERSION_OWNER_TYPE,
  ContractVersionOwnerPolicy,
} from '../contract-document.policy';
import { ContractLinksService } from './contract-links.service';
import { InAppESign } from '../esign/in-app-esign';
import { SignatureRequestsService } from '../esign/signature-requests.service';
import { PortalRespondService } from '../../portal/portal-respond.service';
import { DrizzlePortalRespondStore } from '../../portal/portal.store';
import { HandoversService } from '../../projects/handovers.service';
import { ProjectsLifecycleService } from '../../projects/projects-lifecycle.service';
import { LedgerService } from '../../ledger/ledger.service';
import { SalesOrdersService } from '../../sales-orders/sales-orders.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const NOW = new Date('2026-11-10T06:00:00Z');
const ACCEPTED = { acceptedByName: 'Ram Thapa', confirm: true };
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
let signatureRequests: SignatureRequestsService;
let links: ContractLinksService;
let handovers: HandoversService;
let projectCallerState: { userId: string; role: RoleKey };
let projectManagerUserId: string;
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

  const customerOrg = await pool.query<{ id: string }>(
    'SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND party_id = $2',
    [fixture.tenantId, fixture.customerPartyId],
  );
  const customerOrgId = customerOrg.rows[0]?.id;
  if (customerOrgId === undefined)
    throw new Error('expected the seeded customer identity organization');
  const portalUser = await createPortalUser(pool, {
    tenantId: fixture.tenantId,
    idpOrgId: customerOrgId,
  });
  const portalPrincipal: Principal = {
    userId: portalUser.userId,
    zitadelUserId: `c17-flow-portal-${portalUser.userId}`,
    tenantId: fixture.tenantId,
    organizationId: fixture.entityId,
    orgKind: 'customer',
    partyId: fixture.customerPartyId,
    idpOrgId: customerOrgId,
    roles: ['customer_user'],
    departmentId: null,
    status: 'active',
    grants: new Map([
      ['portal.quotation.read', 'customer_org'],
      ['portal.quotation.respond', 'customer_org'],
    ]),
  };
  const portalActor: Actor = {
    kind: 'user',
    id: portalUser.userId,
    correlationId: `c17-flow-portal-${randomUUID()}`,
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

  const accountant = staffPrincipal(fixture.ownerUserId, 'accountant');
  const accountantActor = staffActor(fixture.ownerUserId);
  const orderCaller = {
    current: () => ({ scope, actor: accountantActor, principal: accountant }),
  };
  salesOrders = new SalesOrdersService(
    db,
    settings,
    new NumberingService(),
    audit,
    new LedgerService(),
    orderCaller,
    () => NOW,
  );

  const contractPrincipal = staffPrincipal(fixture.ownerUserId, 'management');
  const contractActor = staffActor(fixture.ownerUserId);
  const contractCaller = {
    current: () => ({ scope, actor: contractActor, principal: contractPrincipal }),
  };
  links = new ContractLinksService(audit);
  const contracts = new ContractsService(
    db,
    contractCaller,
    audit,
    new InAppESign(audit),
    () => NOW,
  );

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-c17-flow-'));
  documents = new DocumentsService(
    db,
    new DiskStorageAdapter(storageRoot),
    new SignedLinks(SECRET, new MemoryLinkStore(), () => NOW.getTime()),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  documents.registerOwner(new ContractVersionOwnerPolicy(db));
  signatureRequests = new SignatureRequestsService(
    db,
    contractCaller,
    contracts,
    new InAppESign(audit),
    audit,
    notify as unknown as NotifyService,
    documents,
    {} as RoleCache,
    links,
    () => NOW,
  );

  const ownerIdentity = await ownerPool.query<{ idp_org_id: string }>(
    'SELECT idp_org_id FROM app.users WHERE id = $1',
    [fixture.ownerUserId],
  );
  const idpOrgId = ownerIdentity.rows[0]?.idp_org_id;
  if (idpOrgId === undefined) throw new Error('expected the fixture staff identity organization');
  const pmo = await createStaffUser(ownerPool, {
    ...scope,
    idpOrgId,
    roleKeys: ['pmo'],
  });
  const projectManager = await createStaffUser(ownerPool, {
    ...scope,
    idpOrgId,
    roleKeys: ['operations_head'],
  });
  projectManagerUserId = projectManager.userId;
  projectCallerState = { userId: pmo.userId, role: 'pmo' };
  const projectCaller = {
    current: () => ({
      scope,
      actor: staffActor(projectCallerState.userId),
      principal: staffPrincipal(projectCallerState.userId, projectCallerState.role),
    }),
  };
  const lifecycle = new ProjectsLifecycleService(
    db,
    audit,
    new NumberingService(),
    projectCaller,
    notify as unknown as NotifyService,
    () => NOW,
  );
  handovers = new HandoversService(
    db,
    audit,
    projectCaller,
    lifecycle,
    notify as unknown as NotifyService,
    () => NOW,
  );
  fixedPriceTemplateId = await createContractTemplate();
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

describe('C17 contract wiring flow', () => {
  it('F1 takes a contract-policy deal from portal acceptance to project with no uploaded file', async () => {
    await withTx(db, scope, systemActor('c17-flow-policy'), (tx) =>
      settings.set(tx, 'sales.evidence_policy', 'contract'),
    );
    const accepted = await acceptedQuotation();
    const contract = await approvedContract(accepted);
    const file: GeneratedFile = {
      filename: `signed-${contract.versionId}.pdf`,
      declaredMime: 'application/pdf',
      bytes: PDF,
    };
    const renderActor = systemActor('contract-render-c17-flow');
    const created = await withTx(db, scope, renderActor, (tx) =>
      documents.createGenerated(
        tx,
        { ownerType: CONTRACT_VERSION_OWNER_TYPE, ownerId: contract.versionId },
        file,
      ),
    );
    await documents.receiveGenerated(created, file, { scope, actor: renderActor });

    await signatureRequests.recordSignedCopy(
      contract.contractId,
      contract.versionId,
      {
        documentId: created.documentId,
        signedOn: '2026-11-10',
        signerNames: 'Ram Thapa',
        expectedVersion: 1,
      },
      `c17-flow-signed-copy-${randomUUID()}`,
    );
    const evidenceBeforeConfirm = await evidenceFor(accepted.orderId);
    expect(evidenceBeforeConfirm).toEqual([
      { evidence_kind: 'contract', document_id: created.documentId },
    ]);

    const confirmed = await salesOrders.confirmFromQuotation(
      { quotationVersionId: accepted.versionId, evidenceDocumentIds: [] },
      `c17-flow-confirm-${randomUUID()}`,
    );
    expect(confirmed.order.status).toBe('confirmed');
    expect(await evidenceFor(accepted.orderId)).toEqual(evidenceBeforeConfirm);

    const draft = await handovers.create({ salesOrderId: accepted.orderId });
    const saved = await handovers.save(draft.id, {
      expectedVersion: draft.version,
      checklist: fullChecklist([created.documentId]),
      proposedProjectManagerUserId: projectManagerUserId,
    });
    const submitted = await handovers.submit(draft.id, { expectedVersion: saved.version });
    projectCallerState = { userId: projectManagerUserId, role: 'operations_head' };
    const acceptedHandover = await handovers.decide(
      draft.id,
      { decision: 'accept', expectedVersion: submitted.version },
      `c17-flow-handover-${randomUUID()}`,
    );

    expect(acceptedHandover.status).toBe('accepted');
    expect(await contractStatus(contract.contractId)).toBe('active');
    const projectId = await projectForHandover(draft.id);
    expect(projectId).not.toBeNull();
    expect(await projectContract(projectId!)).toBe(contract.contractId);
    expect(await evidenceFor(accepted.orderId)).toEqual(evidenceBeforeConfirm);
  });
});

function staffPrincipal(userId: string, role: RoleKey): Principal {
  return {
    userId,
    zitadelUserId: `c17-flow-staff-${userId}`,
    tenantId: fixture.tenantId,
    organizationId: fixture.entityId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: grantsOf(role),
  };
}

function staffActor(userId: string): Actor {
  return { kind: 'user', id: userId, correlationId: `c17-flow-${userId}` };
}

async function createContractTemplate(): Promise<string> {
  const result = await withTx(db, scope, systemActor('c17-flow-seed'), (tx) =>
    tx.execute<{ id: string }>(sql`
      INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name,
          status, layout, blocks, signature_block, is_default, published_at)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'contract', 'fixed_price',
          ${`C17 flow ${randomUUID().slice(0, 8)}`}, 'published', 'banded', '[]'::jsonb,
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
  const quotationNumber = `QT-C17-FLOW-${randomUUID().slice(0, 8)}`;

  await withTx(db, scope, systemActor('c17-flow-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.opportunities (id, tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
      VALUES (${opportunityId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
          ${`DEAL-C17-FLOW-${opportunitySequence++}`}, 'C17 contract flow', ${fixture.customerPartyId}::uuid,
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
          ${quotationId}::uuid, 1, 'NPR', '2026-11-09', '2026-12-09', 'C17 test scope', '2 weeks',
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

  await respond.accept(versionId, `c17-flow-accept-${randomUUID()}`, ACCEPTED);
  const rows = await pool.query<{ id: string }>(
    "SELECT id FROM app.sales_orders WHERE quotation_id = $1 AND status <> 'cancelled'",
    [quotationId],
  );
  const orderId = rows.rows[0]?.id;
  if (orderId === undefined) throw new Error('expected portal acceptance to draft the sales order');
  return { quotationId, versionId, orderId };
}

async function approvedContract(
  accepted: AcceptedQuotation,
): Promise<{ contractId: string; versionId: string }> {
  const contractId = randomUUID();
  const versionId = randomUUID();
  const number = `CON-C17-FLOW-${randomUUID().slice(0, 8)}`;

  await withTx(db, scope, systemActor('c17-flow-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.contracts
        (id, tenant_id, organization_id, number, seq, fiscal_year, contract_type, customer_party_id, quotation_id,
         title, owner_user_id, created_by)
      VALUES (${contractId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${number},
          ${contractSequence++}, '2083/84', 'fixed_price', ${fixture.customerPartyId}::uuid,
          ${accepted.quotationId}::uuid, 'C17 contract flow', ${fixture.ownerUserId}::uuid,
          ${fixture.ownerUserId}::uuid)
    `);
    await tx.execute(sql`
      INSERT INTO app.contract_versions
        (id, tenant_id, organization_id, contract_id, version_no, quotation_version_id, template_id,
         template_snapshot, clauses, merged_values, currency, amount, amount_npr, created_by)
      VALUES (${versionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${contractId}::uuid,
          1, ${accepted.versionId}::uuid, ${fixedPriceTemplateId}::uuid,
          ${JSON.stringify({ template: 'C17 flow' })}::jsonb, '[]'::jsonb, '{}'::jsonb, 'NPR', 1000, 1000,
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

function fullChecklist(commercialDocuments: string[]): HandoverChecklistEntry[] {
  return HANDOVER_CHECKLIST_ITEMS.map((item) => ({
    item,
    content: item === 'scope' ? 'Deliver the approved project scope' : `C17 handover ${item}`,
    documentIds: item === 'commercial_terms' ? commercialDocuments : [],
  }));
}

async function evidenceFor(
  orderId: string,
): Promise<{ evidence_kind: string; document_id: string }[]> {
  const result = await pool.query<{ evidence_kind: string; document_id: string }>(
    'SELECT evidence_kind, document_id FROM app.sales_order_evidence WHERE sales_order_id = $1 ORDER BY evidence_kind',
    [orderId],
  );
  return result.rows;
}

async function contractStatus(contractId: string): Promise<string | null> {
  const result = await pool.query<{ status: string }>(
    'SELECT status FROM app.contracts WHERE id = $1',
    [contractId],
  );
  return result.rows[0]?.status ?? null;
}

async function projectForHandover(handoverId: string): Promise<string | null> {
  const result = await pool.query<{ project_id: string }>(
    'SELECT project_id FROM app.project_handovers WHERE id = $1',
    [handoverId],
  );
  return result.rows[0]?.project_id ?? null;
}

async function projectContract(projectId: string): Promise<string | null> {
  const result = await pool.query<{ contract_id: string | null }>(
    'SELECT contract_id FROM app.projects WHERE id = $1',
    [projectId],
  );
  return result.rows[0]?.contract_id ?? null;
}
