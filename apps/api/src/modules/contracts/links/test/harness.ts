import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createDb, createPortalUser, type DbHandle } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import { systemActor, withTx, type Actor, type TxScope } from '../../../../platform/db/tx';
import { DiskStorageAdapter } from '../../../../platform/documents/storage.adapter';
import {
  DocumentsService,
  type GeneratedFile,
} from '../../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../../platform/documents/signed-link';
import type { NotifyService } from '../../../../platform/notify/notify.service';
import { SettingsService } from '../../../../platform/settings/settings.service';
import { OpportunitiesService } from '../../../opportunities/opportunities.service';
import { PortalRespondService } from '../../../portal/portal-respond.service';
import { DrizzlePortalRespondStore } from '../../../portal/portal.store';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../../quotations/drafting/quotation.fixture';
import { QuotationOutcomeService } from '../../../quotations/outcome/quotation-outcome.service';
import {
  CONTRACT_VERSION_OWNER_TYPE,
  ContractVersionOwnerPolicy,
} from '../../contract-document.policy';
import { ContractLinksService } from '../contract-links.service';

export const CONTRACT_LINKS_SECRET = 'an-integration-test-secret-of-32-plus-chars';
export const CONTRACT_LINKS_NOW = new Date('2026-11-10T06:00:00Z');
export const CONTRACT_LINKS_SIGNED = { acceptedByName: 'Ram Thapa', confirm: true };
export const CONTRACT_LINKS_PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  Buffer.alloc(200, 0x20),
]);

export class MemoryLinkStore implements LinkStore {
  private readonly keys = new Set<string>();

  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

export interface AcceptedQuotation {
  quotationId: string;
  versionId: string;
  orderId: string;
}

export interface ApprovedContractVersion {
  contractId: string;
  versionId: string;
  number: string;
}

export interface SignedVersion {
  contractId: string;
  versionId: string;
  documentId: string;
}

export function firstRow<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('expected a row');
  return row;
}

export const grantsOfRole = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

export async function auditEventCount(
  ownerPool: DbHandle['pool'],
  entityId: string,
  action: string,
): Promise<number> {
  const result = await ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(result.rows[0]?.count ?? '0');
}

export async function readContractStatus(
  pool: DbHandle['pool'],
  contractId: string,
): Promise<string> {
  const result = await pool.query<{ status: string }>(
    'SELECT status FROM app.contracts WHERE id = $1',
    [contractId],
  );
  return firstRow(result.rows).status;
}

export function createContractLinksHarness(
  options: { storagePrefix?: string; now?: Date; withNdaTemplate?: boolean } = {},
) {
  const now = options.now ?? CONTRACT_LINKS_NOW;
  const storagePrefix = options.storagePrefix ?? 'bos-contract-links-';

  let testDb: TestDatabase;
  let pool!: DbHandle['pool'];
  let ownerPool!: DbHandle['pool'];
  let db!: QuotationFixtureDb;
  let fixture!: QuotationFixture;
  let scope!: TxScope;
  let audit!: AuditService;
  let settings!: SettingsService;
  let documents!: DocumentsService;
  let storageRoot = '';
  let fixedPriceTemplateId = '';
  let ndaTemplateId = '';
  let portalPrincipal!: Principal;
  let portalActor!: Actor;
  let respond!: PortalRespondService;
  let links!: ContractLinksService;
  let opportunitySequence = 1;
  let contractSequence = 1;

  const notify = {
    notifyUser: vi.fn(() => Promise.resolve()),
    notifyRole: vi.fn(() => Promise.resolve()),
    nudge: vi.fn(() => Promise.resolve()),
  };

  async function createContractTemplate(contractType: 'fixed_price' | 'nda'): Promise<string> {
    const result = await withTx(db, scope, systemActor('c17-test-seed'), (tx) =>
      tx.execute<{ id: string }>(sql`
        INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name,
            status, layout, blocks, signature_block, is_default, published_at)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, 'contract', ${contractType},
            ${`C17 ${contractType} ${randomUUID().slice(0, 8)}`}, 'published', 'banded', '[]'::jsonb,
            ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb, true, ${now})
        RETURNING id
      `),
    );
    return firstRow(result.rows).id;
  }

  async function setup() {
    testDb = await createTestDatabase();
    const appHandle = createDb(testDb.appNoRlsUrl, { max: 8 });
    pool = appHandle.pool;
    ownerPool = createDb(testDb.ownerUrl, { max: 2 }).pool;
    db = appHandle.db as unknown as QuotationFixtureDb;
    fixture = await seedQuotationFixture(db);
    scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };

    audit = new AuditService(db);
    settings = new SettingsService(db);
    const opportunities = new OpportunitiesService(
      db,
      {} as never,
      audit,
      {} as never,
      {} as never,
    );
    const outcomes = new QuotationOutcomeService(
      settings,
      opportunities,
      notify as unknown as NotifyService,
      audit,
      () => now,
    );

    const idpOrg = await pool.query<{ id: string }>(
      'SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND party_id = $2',
      [fixture.tenantId, fixture.customerPartyId],
    );
    const idpOrgId = firstRow(idpOrg.rows).id;
    const portalUser = await createPortalUser(pool, { tenantId: fixture.tenantId, idpOrgId });
    portalPrincipal = {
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
    portalActor = {
      kind: 'user',
      id: portalUser.userId,
      correlationId: `c17-${randomUUID()}`,
    };
    respond = new PortalRespondService(
      db,
      { current: () => portalPrincipal },
      { current: () => portalActor },
      new DrizzlePortalRespondStore(),
      outcomes,
      notify as unknown as NotifyService,
      () => now,
    );

    storageRoot = await mkdtemp(join(tmpdir(), storagePrefix));
    documents = new DocumentsService(
      db,
      new DiskStorageAdapter(storageRoot),
      new SignedLinks(CONTRACT_LINKS_SECRET, new MemoryLinkStore(), () => now.getTime()),
      { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
      { assert: vi.fn() },
      { record: vi.fn().mockResolvedValue(undefined) },
    );
    documents.registerOwner(new ContractVersionOwnerPolicy(db));
    links = new ContractLinksService(audit);

    fixedPriceTemplateId = await createContractTemplate('fixed_price');
    if (options.withNdaTemplate) {
      ndaTemplateId = await createContractTemplate('nda');
    }
  }

  async function teardown() {
    await pool?.end();
    await ownerPool?.end();
    await testDb?.drop();
    if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
  }

  function staffPrincipal(userId: string, role: RoleKey): Principal {
    return {
      userId,
      zitadelUserId: `c17-${role}-${userId}`,
      tenantId: fixture.tenantId,
      organizationId: fixture.entityId,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [role],
      departmentId: null,
      status: 'active',
      grants: grantsOfRole(role),
    };
  }

  function staffActor(userId: string): Actor {
    return { kind: 'user', id: userId, correlationId: `c17-${userId}` };
  }

  async function acceptedQuotation(): Promise<AcceptedQuotation> {
    const opportunityId = randomUUID();
    const quotationId = randomUUID();
    const versionId = randomUUID();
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
        VALUES (${versionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
            ${quotationId}::uuid, 1, 'NPR', '2026-11-09', '2026-12-09', 'C17 test scope', '2 weeks',
            ${JSON.stringify([{ label: 'Advance', percent: '100' }])}::jsonb, 1000, 0, 1000, 130, 1130)
      `);
      await tx.execute(sql`
        INSERT INTO app.quotation_lines
          (tenant_id, organization_id, version_id, line_no, description, uom, quantity, unit_price, tax_code_id,
           gross, discount_alloc, taxable)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${versionId}::uuid,
            1, 'C17 service', 'lot', 1, 1000, ${taxCodeId}::uuid, 1000, 0, 1000)
      `);
      await tx.execute(sql`
        INSERT INTO app.quotation_tax_summary
          (tenant_id, organization_id, version_id, tax_code_id, label, rate, base, tax)
        VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${versionId}::uuid,
            ${taxCodeId}::uuid, 'VAT', 13, 1000, 130)
      `);
      await tx.execute(sql`
        UPDATE app.quotation_versions
           SET status = 'submitted', submitted_at = ${now}, fx_rate = 1, amount_npr = total,
               npr_taxable_amount = taxable_amount, content_sha256 = decode(repeat('ab', 32), 'hex'),
               snapshot_sha256 = decode(repeat('ab', 32), 'hex')
         WHERE id = ${versionId}::uuid
      `);
      await tx.execute(sql`
        UPDATE app.quotation_versions SET status = 'approved', approved_at = ${now}
         WHERE id = ${versionId}::uuid
      `);
      await tx.execute(sql`
        UPDATE app.quotation_versions SET status = 'sent', sent_at = ${now}
         WHERE id = ${versionId}::uuid
      `);
    });

    await respond.accept(versionId, `accept-${randomUUID()}`, CONTRACT_LINKS_SIGNED);
    const orderResult = await pool.query<{ id: string }>(
      "SELECT id FROM app.sales_orders WHERE quotation_id = $1 AND status <> 'cancelled'",
      [quotationId],
    );
    return { quotationId, versionId, orderId: firstRow(orderResult.rows).id };
  }

  async function approvedVersion(
    world: AcceptedQuotation | null,
    contractType: 'fixed_price' | 'nda' = 'fixed_price',
  ): Promise<ApprovedContractVersion> {
    const contractId = randomUUID();
    const versionId = randomUUID();
    const templateId = contractType === 'nda' ? ndaTemplateId : fixedPriceTemplateId;
    const number = `CON-C17-${randomUUID().slice(0, 8)}`;

    await withTx(db, scope, systemActor('c17-test-seed'), async (tx) => {
      await tx.execute(sql`
        INSERT INTO app.contracts
          (id, tenant_id, organization_id, number, seq, fiscal_year, contract_type, customer_party_id, quotation_id,
           title, owner_user_id, created_by)
        VALUES (${contractId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${number},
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
        UPDATE app.contract_versions SET status = 'approved', approved_at = ${now}
         WHERE id = ${versionId}::uuid
      `);
      await tx.execute(sql`
        UPDATE app.contracts SET current_version_id = ${versionId}::uuid
         WHERE id = ${contractId}::uuid
      `);
    });
    return { contractId, versionId, number };
  }

  async function signedCopy(
    approved: { contractId: string; versionId: string },
    opts: {
      via: 'upload' | 'in_app';
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
    } = { via: 'upload' },
  ): Promise<SignedVersion> {
    const actor = systemActor('contract-signing-test');
    await withTx(db, scope, actor, async (tx) => {
      if (opts.effectiveFrom !== undefined || opts.effectiveTo !== undefined) {
        await tx.execute(sql`
          UPDATE app.contracts
             SET effective_from = ${opts.effectiveFrom ?? null}::date,
                 effective_to = ${opts.effectiveTo ?? null}::date
           WHERE id = ${approved.contractId}::uuid
        `);
      }
      await tx.execute(sql`
        UPDATE app.contract_versions
           SET status = 'signed', signed_at = ${now}, signed_via = ${opts.via}, version = version + 1
         WHERE id = ${approved.versionId}::uuid
      `);
    });

    const file: GeneratedFile = {
      filename: `signed-${approved.versionId}.pdf`,
      declaredMime: 'application/pdf',
      bytes: CONTRACT_LINKS_PDF,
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
    return {
      contractId: approved.contractId,
      versionId: approved.versionId,
      documentId: created.documentId,
    };
  }

  async function signedVersion(
    world: AcceptedQuotation,
    opts: {
      via: 'upload' | 'in_app';
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
    } = { via: 'upload' },
  ): Promise<SignedVersion> {
    const approved = await approvedVersion(world);
    return signedCopy(approved, opts);
  }

  async function signedNdaVersion(): Promise<SignedVersion> {
    return signedCopy(await approvedVersion(null, 'nda'), { via: 'upload' });
  }

  const auditCount = (entityId: string, action: string) =>
    auditEventCount(ownerPool, entityId, action);

  const contractStatus = (contractId: string) => readContractStatus(pool, contractId);

  async function contractSalesOrder(contractId: string): Promise<string | null> {
    const result = await pool.query<{ sales_order_id: string | null }>(
      'SELECT sales_order_id FROM app.contracts WHERE id = $1',
      [contractId],
    );
    return result.rows[0]?.sales_order_id ?? null;
  }

  async function evidenceCount(salesOrderId: string): Promise<number> {
    const result = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM app.sales_order_evidence WHERE sales_order_id = $1',
      [salesOrderId],
    );
    return Number(firstRow(result.rows).count);
  }

  async function contractProject(contractId: string): Promise<string | null> {
    const result = await pool.query<{ project_id: string | null }>(
      'SELECT project_id FROM app.contracts WHERE id = $1',
      [contractId],
    );
    return firstRow(result.rows).project_id;
  }

  async function projectContract(projectId: string): Promise<string | null> {
    const result = await pool.query<{ contract_id: string | null }>(
      'SELECT contract_id FROM app.projects WHERE id = $1',
      [projectId],
    );
    return result.rows[0]?.contract_id ?? null;
  }

  return {
    setup,
    teardown,
    notify,
    get db() {
      return db;
    },
    get pool() {
      return pool;
    },
    get ownerPool() {
      return ownerPool;
    },
    get fixture() {
      return fixture;
    },
    get scope() {
      return scope;
    },
    get audit() {
      return audit;
    },
    get settings() {
      return settings;
    },
    get documents() {
      return documents;
    },
    get respond() {
      return respond;
    },
    get links() {
      return links;
    },
    get portalPrincipal() {
      return portalPrincipal;
    },
    get portalActor() {
      return portalActor;
    },
    get fixedPriceTemplateId() {
      return fixedPriceTemplateId;
    },
    get ndaTemplateId() {
      return ndaTemplateId;
    },
    createContractTemplate,
    staffPrincipal,
    staffActor,
    acceptedQuotation,
    approvedVersion,
    signedCopy,
    signedVersion,
    signedNdaVersion,
    auditCount,
    contractStatus,
    contractSalesOrder,
    evidenceCount,
    contractProject,
    projectContract,
  };
}
