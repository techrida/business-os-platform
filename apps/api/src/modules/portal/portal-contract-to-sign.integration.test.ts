import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_DATE_FORMAT,
  DEFAULT_NUMBER_SYSTEMS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
} from '@bos/contracts';
import { createPortalUser } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { DocumentsService } from '../../platform/documents/documents.service';
import { PortalService } from './portal.service';
import {
  DrizzlePortalQuotationStore,
  type PortalQuotationStore,
  type PortalViewSource,
} from './portal.store';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';

let testDb: TestDatabase;
let pool: Pool;
let ownerPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scope: TxScope;
let portal: Principal;
let quotationVersionId: string;
let contractId: string;
let contractNumber: string;
let signerId: string;
let service: PortalService;
let sequence = 30_000;

const acceptedSource = (versionId: string, number: string): PortalViewSource => ({
  version: {
    id: versionId,
    revisionNo: 1,
    billingMode: 'schedule',
    status: 'accepted',
    rejectionSource: null,
    currency: 'NPR',
    issueDate: '2026-11-09',
    validUntil: '2026-12-09',
    scope: 'C17 portal contract signing',
    assumptions: null,
    exclusions: null,
    termsAndConditions: null,
    deliveryTimeline: '2 weeks',
    paymentSchedule: [{ label: 'Advance', percent: '100' }],
    subtotal: '1000.00',
    discountAmount: '0.00',
    taxableAmount: '1000.00',
    taxAmount: '0.00',
    total: '1000.00',
    renderState: 'none',
    renderedDocumentId: null,
    renderedSha256: null,
    fxRate: '1.000000',
    amountNpr: '1000.00',
    internalCostTotal: '500.00',
    marginPct: '50.0000',
  } as PortalViewSource['version'],
  quotation: { number },
  customer: {
    legalName: 'C17 Customer Pvt. Ltd.',
    panVatNo: null,
    country: 'NP',
    addressLine: '1 Durbar Marg',
    addressCity: 'Kathmandu',
  },
  contact: { fullName: 'Sita Rai', emailNorm: 'sita@example.test' },
  paymentTerm: null,
  lines: [
    {
      lineNo: 1,
      description: 'C17 service',
      uom: 'lot',
      quantity: '1.0000',
      unitPrice: '1000.00',
      gross: '1000.00',
      unitCost: '500.00',
    } as PortalViewSource['lines'][number],
  ],
  taxSummary: [],
  issuerLegalName: 'C17 Supplier Pvt. Ltd.',
  documentStyle: null,
  renderAttempts: 0,
  quotationCancelled: false,
  sentAt: new Date('2026-11-10T06:00:00.000Z'),
});

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: pool });
  fixture = await seedQuotationFixture(db);
  scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };

  const customerOrg = await ownerPool.query<{ id: string }>(
    'SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND party_id = $2 AND kind = $3',
    [fixture.tenantId, fixture.customerPartyId, 'customer'],
  );
  const idpOrgId = customerOrg.rows[0]?.id;
  if (idpOrgId === undefined)
    throw new Error('Expected the fixture customer identity organization.');
  const portalUser = await createPortalUser(pool, { tenantId: fixture.tenantId, idpOrgId });
  portal = {
    userId: portalUser.userId,
    zitadelUserId: `c17-contract-to-sign-${portalUser.userId}`,
    ...scope,
    orgKind: 'customer',
    partyId: fixture.customerPartyId,
    idpOrgId,
    roles: ['customer_user'],
    departmentId: null,
    status: 'active',
    grants: new Map([
      ['portal.quotation.read', 'customer_org'],
      ['portal.contract.sign', 'customer_org'],
    ]),
  };

  const seeded = await seedSigningWorld(portal.userId);
  quotationVersionId = seeded.quotationVersionId;
  contractId = seeded.contractId;
  contractNumber = seeded.contractNumber;
  signerId = seeded.signerId;

  const realStore = new DrizzlePortalQuotationStore(db);
  const source = acceptedSource(quotationVersionId, seeded.quotationNumber);
  const store: PortalQuotationStore = {
    listVersions: () => Promise.resolve([]),
    loadView: (_p: Principal, id: string) =>
      Promise.resolve(id === quotationVersionId ? source : undefined),
    loadDocumentHead: () => Promise.resolve(undefined),
    loadAcceptance: () =>
      Promise.resolve({
        actorKind: 'customer_user' as const,
        evidenceKinds: ['signed_quote' as const],
        confirmed: false,
      }),
    loadEvidenceFiles: () => Promise.resolve([]),
    loadContractToSign: (p: Principal, inputScope: TxScope, id: string) =>
      realStore.loadContractToSign(p, inputScope, id),
  };
  const settings = {
    get: (_scope: TxScope, key: string): Promise<unknown> =>
      Promise.resolve(
        key === 'entity.address'
          ? { line: '1 Durbar Marg', city: 'Kathmandu', country: 'NP' }
          : key === 'entity.pan_vat_no'
            ? '301234567'
            : key === 'format.number_systems'
              ? DEFAULT_NUMBER_SYSTEMS
              : key === 'format.date'
                ? DEFAULT_DATE_FORMAT
                : key === 'sales.evidence_policy'
                  ? 'signed_quote'
                  : null,
      ),
  };
  service = new PortalService(
    { current: () => portal },
    store,
    { listForOwner: () => Promise.resolve([]) } as unknown as DocumentsService,
    settings as never,
  );
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('portal quotation contract to sign', () => {
  it('P8 shows the contract to the next signer', async () => {
    const view = await service.get(quotationVersionId);

    expect(view.contractToSign).toEqual({ id: contractId, number: contractNumber });
  });

  it('P9 hides the contract after it is no longer the caller’s turn', async () => {
    await withTx(db, scope, systemActor('c17-contract-to-sign-signed'), (tx) =>
      tx.execute(sql`
        UPDATE app.contract_signers
           SET status = 'signed', signed_at = now(), method = 'typed', typed_name = 'Portal customer signer'
         WHERE tenant_id = ${scope.tenantId}::uuid AND organization_id = ${scope.organizationId}::uuid
           AND id = ${signerId}::uuid
      `),
    );

    const view = await service.get(quotationVersionId);

    expect(view.contractToSign).toBeNull();
  });
});

async function seedSigningWorld(userId: string): Promise<{
  quotationVersionId: string;
  quotationNumber: string;
  contractId: string;
  contractNumber: string;
  signerId: string;
}> {
  const opportunityId = randomUUID();
  const qId = randomUUID();
  const qVersionId = randomUUID();
  const qNumber = `QT-C17-TO-SIGN-${sequence}`;
  const cId = randomUUID();
  const cVersionId = randomUUID();
  const requestId = randomUUID();
  const signer = randomUUID();
  const companySigner = randomUUID();
  const templateId = randomUUID();
  const contractNumber = `CON-C17-TO-SIGN-${sequence++}`;
  const now = new Date('2026-11-10T06:00:00.000Z');
  const snapshot = {
    templateId,
    name: 'C17 contract to sign',
    layout: 'banded',
    blocks: [],
    signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
    takenAt: now.toISOString(),
  };

  await withTx(db, scope, systemActor('c17-contract-to-sign-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.document_templates (id, tenant_id, organization_id, document_type, contract_type,
        name, status, layout, blocks, signature_block, published_at, wording_confirmed_at, wording_confirmed_by)
      VALUES (${templateId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        'contract', 'nda', 'C17 portal contract to sign', 'published', 'banded', '[]'::jsonb,
        ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb, ${now}, ${now}, ${fixture.ownerUserId}::uuid)
    `);
    await tx.execute(sql`
      INSERT INTO app.opportunities (id, tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
      VALUES (${opportunityId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${`DEAL-C17-TO-SIGN-${sequence}`}, 'C17 contract to sign', ${fixture.customerPartyId}::uuid,
        ${fixture.ownerUserId}::uuid, 'quotation_sent')
    `);
    await tx.execute(sql`
      INSERT INTO app.quotations (id, tenant_id, organization_id, number, customer_party_id, opportunity_id)
      VALUES (${qId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${qNumber}, ${fixture.customerPartyId}::uuid, ${opportunityId}::uuid)
    `);
    await tx.execute(sql`
      INSERT INTO app.quotation_versions
        (id, tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until, scope,
         delivery_timeline, payment_schedule, subtotal, discount_amount, taxable_amount, tax_amount, total)
      VALUES (${qVersionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${qId}::uuid, 1, 'NPR', '2026-11-09', '2026-12-09', 'C17 contract to sign', '2 weeks',
        ${JSON.stringify([{ label: 'Advance', percent: '100' }])}::jsonb, 1000, 0, 1000, 0, 1000)
    `);
    await tx.execute(sql`
      INSERT INTO app.quotation_lines
        (tenant_id, organization_id, version_id, line_no, description, uom, quantity, unit_price, tax_code_id,
         gross, discount_alloc, taxable)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${qVersionId}::uuid,
        1, 'C17 service', 'lot', 1, 1000, ${fixture.taxCodeExemptId}::uuid, 1000, 0, 1000)
    `);
    await tx.execute(sql`
      INSERT INTO app.quotation_tax_summary (tenant_id, organization_id, version_id, tax_code_id, label, rate, base, tax)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${qVersionId}::uuid,
        ${fixture.taxCodeExemptId}::uuid, 'Exempt', 0, 1000, 0)
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions
         SET status = 'submitted', submitted_at = ${now}, fx_rate = 1, amount_npr = total,
             npr_taxable_amount = taxable_amount, content_sha256 = decode(repeat('cd', 32), 'hex'),
             snapshot_sha256 = decode(repeat('cd', 32), 'hex')
       WHERE id = ${qVersionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions SET status = 'approved', approved_at = ${now}
       WHERE id = ${qVersionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions SET status = 'sent', sent_at = ${now}
       WHERE id = ${qVersionId}::uuid
    `);
    await tx.execute(sql`
      INSERT INTO app.quotation_acceptances
        (tenant_id, organization_id, version_id, outcome, actor_kind, actor_id, decided_on, evidence_kinds,
         accepted_by_name)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${qVersionId}::uuid, 'accepted',
        'customer_user', ${userId}::uuid, '2026-11-10', ARRAY['signed_quote']::text[], 'Portal customer')
    `);
    await tx.execute(sql`
      UPDATE app.quotation_versions SET status = 'accepted', accepted_at = ${now}
       WHERE id = ${qVersionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.quotations SET current_version_id = ${qVersionId}::uuid WHERE id = ${qId}::uuid
    `);
    await tx.execute(sql`
      INSERT INTO app.contracts (id, tenant_id, organization_id, number, seq, fiscal_year, contract_type,
        customer_party_id, quotation_id, title, owner_user_id, created_by)
      VALUES (${cId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${contractNumber},
        ${sequence}, '2083/84', 'nda', ${fixture.customerPartyId}::uuid, ${qId}::uuid,
        'C17 contract to sign', ${fixture.ownerUserId}::uuid, ${fixture.ownerUserId}::uuid)
    `);
    await tx.execute(sql`
      INSERT INTO app.contract_versions (id, tenant_id, organization_id, contract_id, version_no,
        quotation_version_id, template_id, template_snapshot, clauses, created_by)
      VALUES (${cVersionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${cId}::uuid,
        1, ${qVersionId}::uuid, ${templateId}::uuid, ${JSON.stringify(snapshot)}::jsonb, '[]'::jsonb,
        ${fixture.ownerUserId}::uuid)
    `);
    await tx.execute(sql`
      UPDATE app.contracts SET current_version_id = ${cVersionId}::uuid WHERE id = ${cId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.contract_versions SET status = 'approved', render_state = 'rendered',
        rendered_sha256 = sha256('C17 contract to sign'::bytea), content_sha256 = sha256('C17 contract to sign'::bytea)
       WHERE id = ${cVersionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.contract_versions SET status = 'out_for_signature' WHERE id = ${cVersionId}::uuid
    `);
    await tx.execute(sql`
      INSERT INTO app.contract_signature_requests (id, tenant_id, organization_id, contract_version_id,
        document_sha256, expires_at, sent_by, sent_at)
      VALUES (${requestId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${cVersionId}::uuid,
        sha256('C17 request'::bytea), ${new Date(now.getTime() + 86_400_000)}, ${fixture.ownerUserId}::uuid, ${now})
    `);
    await tx.execute(sql`
      INSERT INTO app.contract_signers (id, tenant_id, organization_id, request_id, seq, party, user_id, name, email, status)
      VALUES (${signer}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${requestId}::uuid, 1,
        'customer', ${userId}::uuid, 'Portal customer signer', 'customer@example.test', 'pending'),
        (${companySigner}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${requestId}::uuid, 2,
        'company', ${fixture.ownerUserId}::uuid, 'Company signer', 'staff@example.test', 'pending')
    `);
  });

  return {
    quotationVersionId: qVersionId,
    quotationNumber: qNumber,
    contractId: cId,
    contractNumber,
    signerId: signer,
  };
}
