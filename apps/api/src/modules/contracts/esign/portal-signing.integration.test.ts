import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { DEFAULT_TEMPLATE_SIGNATURE_BLOCK } from '@bos/contracts';
import { createParty, createPortalUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentsService } from '../../../platform/documents/documents.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { PortalCaller } from '../../portal/portal.caller';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import { PortalContractsService } from '../links/portal-contracts.service';
import { InAppESign } from './in-app-esign';

let testDb: TestDatabase;
let pool: Pool;
let ownerPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let portalA: Principal;
let portalB: Principal;
let contractId: string;
let requestId: string;
let service: PortalContractsService;

const grants = new Map([
  ['portal.contract.read', 'customer_org'],
  ['portal.contract.sign', 'customer_org'],
]) as Principal['grants'];

function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore(`c16-${randomUUID()}`, () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

async function viewedCount(): Promise<number> {
  const { rows } = await withTx(
    db,
    scopeA,
    systemActor('c16-portal-read-test'),
    (tx) =>
      tx.execute<{ total: number }>(sql`
      SELECT count(*)::int AS total FROM app.contract_signature_events
       WHERE tenant_id = ${scopeA.tenantId}::uuid AND organization_id = ${scopeA.organizationId}::uuid
         AND request_id = ${requestId}::uuid AND kind = 'viewed'`),
    READ_ONLY,
  );
  return rows[0]?.total ?? 0;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: pool });
  fixture = await seedQuotationFixture(db);
  scopeA = { tenantId: fixture.tenantId, organizationId: fixture.entityId };

  const { rows: idpRows } = await ownerPool.query<{ id: string }>(
    'SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND party_id = $2 AND kind = $3',
    [scopeA.tenantId, fixture.customerPartyId, 'customer'],
  );
  const idpOrgId = idpRows[0]?.id;
  if (idpOrgId === undefined) throw new Error('Portal fixture did not create its customer org.');
  const userA = await createPortalUser(pool, {
    tenantId: scopeA.tenantId,
    idpOrgId,
  });
  portalA = {
    userId: userA.userId,
    zitadelUserId: `z-${userA.userId}`,
    ...scopeA,
    orgKind: 'customer',
    partyId: fixture.customerPartyId,
    idpOrgId,
    roles: ['customer_user'],
    departmentId: null,
    status: 'active',
    grants,
  };

  const tenantB = await createTenantWithEntity(pool);
  const partyB = await createParty(pool, { tenantId: tenantB.tenantId, kind: 'customer' });
  const userB = await createPortalUser(pool, {
    tenantId: tenantB.tenantId,
    idpOrgId: partyB.idpOrgId,
  });
  scopeB = { tenantId: tenantB.tenantId, organizationId: tenantB.organizationId };
  portalB = {
    userId: userB.userId,
    zitadelUserId: `z-${userB.userId}`,
    ...scopeB,
    orgKind: 'customer',
    partyId: partyB.partyId,
    idpOrgId: partyB.idpOrgId,
    roles: ['customer_user'],
    departmentId: null,
    status: 'active',
    grants,
  };

  const audit = new AuditService(db);
  const esign = new InAppESign(audit);
  service = new PortalContractsService(db, new PortalCaller(), {} as DocumentsService, esign);

  const templateId = randomUUID();
  const contract = randomUUID();
  const version = randomUUID();
  requestId = randomUUID();
  contractId = contract;
  const signerId = randomUUID();
  const now = new Date();
  await withTx(db, scopeA, systemActor('c16-portal-test-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.document_templates (id, tenant_id, organization_id, document_type, contract_type, name,
        status, layout, blocks, signature_block, published_at, wording_confirmed_at, wording_confirmed_by)
       VALUES (${templateId}::uuid, ${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid, 'contract', 'nda', 'C16 portal signing', 'published', 'banded', '[]'::jsonb,
        ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb, now(), now(), ${fixture.ownerUserId}::uuid)`);
    const seq = 70_000 + Math.floor(Math.random() * 10_000);
    const number = `CON-C16-${seq}`;
    await tx.execute(sql`
      INSERT INTO app.contracts (id, tenant_id, organization_id, number, seq, fiscal_year, contract_type,
        customer_party_id, title, owner_user_id, created_by)
       VALUES (${contract}::uuid, ${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid, ${number}, ${seq}, '2083/84', 'nda', ${fixture.customerPartyId}::uuid, 'Portal signing test', ${fixture.ownerUserId}::uuid, ${fixture.ownerUserId}::uuid)`);
    const snapshot = {
      templateId,
      name: 'C16 portal signing',
      layout: 'banded',
      blocks: [],
      signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
      takenAt: now.toISOString(),
    };
    await tx.execute(sql`
      INSERT INTO app.contract_versions (id, tenant_id, organization_id, contract_id, version_no, status,
        template_id, template_snapshot, clauses, created_by)
       VALUES (${version}::uuid, ${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid, ${contract}::uuid, 1, 'draft', ${templateId}::uuid, ${JSON.stringify(snapshot)}::jsonb, '[]'::jsonb, ${fixture.ownerUserId}::uuid)`);
    await tx.execute(
      sql`UPDATE app.contracts SET current_version_id = ${version}::uuid WHERE id = ${contract}::uuid`,
    );
    await tx.execute(sql`
      UPDATE app.contract_versions SET status = 'approved', render_state = 'rendered',
        rendered_sha256 = sha256('signed source'::bytea), content_sha256 = sha256('signed source'::bytea)
       WHERE id = ${version}::uuid`);
    await tx.execute(
      sql`UPDATE app.contract_versions SET status = 'out_for_signature' WHERE id = ${version}::uuid`,
    );
    await tx.execute(sql`
      INSERT INTO app.contract_signature_requests (id, tenant_id, organization_id, contract_version_id,
        document_sha256, expires_at, sent_by)
       VALUES (${requestId}::uuid, ${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid, ${version}::uuid,
         sha256('signed source'::bytea), ${new Date(now.getTime() + 86_400_000)}, ${fixture.ownerUserId}::uuid)`);
    await tx.execute(sql`
      INSERT INTO app.contract_signers (id, tenant_id, organization_id, request_id, seq, party, user_id,
        name, email, status)
       VALUES (${signerId}::uuid, ${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid, ${requestId}::uuid, 1, 'customer', ${userA.userId}::uuid, 'Portal signer', 'portal-signer@example.test', 'pending')`);
  });
});

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('portal contract signing reads', () => {
  it('P1 GET stays read only; POST viewed records one first view', async () => {
    const first = await asCaller(portalA, () => service.get(contractId));
    const second = await asCaller(portalA, () => service.get(contractId));
    expect(first.state).toBe('awaiting_signature');
    expect(first.canSign).toBe(true);
    expect(second.signers.filter((signer) => signer.isCaller)).toHaveLength(1);
    expect(await viewedCount()).toBe(0);

    await asCaller(portalA, () => service.recordViewed(contractId));
    await asCaller(portalA, () => service.recordViewed(contractId));
    expect(await viewedCount()).toBe(1);
  });

  it('P2 a foreign tenant cannot read the contract or record a view', async () => {
    const before = await viewedCount();
    await expect(asCaller(portalB, () => service.get(contractId))).rejects.toMatchObject({
      status: 404,
    });
    await expect(asCaller(portalB, () => service.recordViewed(contractId))).rejects.toMatchObject({
      status: 404,
    });
    expect(await viewedCount()).toBe(before);
  });
});
