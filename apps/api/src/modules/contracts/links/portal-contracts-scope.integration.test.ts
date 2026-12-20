import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { DEFAULT_TEMPLATE_SIGNATURE_BLOCK } from '@bos/contracts';
import { createParty, createPortalUser } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentsService } from '../../../platform/documents/documents.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import { PortalCaller } from '../../portal/portal.caller';
import { PortalContractsService } from './portal-contracts.service';
import { InAppESign } from '../esign/in-app-esign';

let testDb: TestDatabase;
let pool: Pool;
let ownerPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scope: TxScope;
let customerA: Principal;
let customerB: Principal;
let service: PortalContractsService;
let templateId: string;
let contractSequence = 40_000;

const grants = new Map([['portal.contract.read', 'customer_org']]) as Principal['grants'];

function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore(
    `c17-portal-contracts-${randomUUID()}`,
    () => {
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
    },
    { ip: '203.0.113.16', userAgent: 'C17 portal contracts scope test' },
  );
}

async function signingWorld(partyId: string, userId: string): Promise<string> {
  contractSequence += 1;
  const contractId = randomUUID();
  const versionId = randomUUID();
  const requestId = randomUUID();
  const number = `CON-C17-SCOPE-${contractSequence}`;
  const sentAt = new Date('2026-11-10T06:00:00Z');
  const snapshot = {
    templateId,
    name: 'C17 portal contract scope',
    layout: 'banded',
    blocks: [],
    signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
    takenAt: sentAt.toISOString(),
  };

  await withTx(db, scope, systemActor('c17-portal-contracts-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.contracts (id, tenant_id, organization_id, number, seq, fiscal_year,
        contract_type, customer_party_id, title, owner_user_id, created_by)
      VALUES (${contractId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${number}, ${contractSequence}, '2083/84', 'nda', ${partyId}::uuid,
        'C17 portal scope test', ${fixture.ownerUserId}::uuid, ${fixture.ownerUserId}::uuid)
    `);
    await tx.execute(sql`
      INSERT INTO app.contract_versions (id, tenant_id, organization_id, contract_id, version_no,
        status, template_id, template_snapshot, clauses, created_by)
      VALUES (${versionId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${contractId}::uuid, 1, 'draft', ${templateId}::uuid, ${JSON.stringify(snapshot)}::jsonb,
        '[]'::jsonb, ${fixture.ownerUserId}::uuid)
    `);
    await tx.execute(sql`
      UPDATE app.contracts SET current_version_id = ${versionId}::uuid WHERE id = ${contractId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.contract_versions SET status = 'approved', render_state = 'rendered',
        rendered_sha256 = sha256('C17 scope'::bytea), content_sha256 = sha256('C17 scope'::bytea)
      WHERE id = ${versionId}::uuid
    `);
    await tx.execute(sql`
      UPDATE app.contract_versions SET status = 'out_for_signature' WHERE id = ${versionId}::uuid
    `);
    await tx.execute(sql`
      INSERT INTO app.contract_signature_requests (id, tenant_id, organization_id,
        contract_version_id, document_sha256, expires_at, sent_by, sent_at)
      VALUES (${requestId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        ${versionId}::uuid, sha256('C17 scope'::bytea), ${new Date(sentAt.getTime() + 86_400_000)},
        ${fixture.ownerUserId}::uuid, ${sentAt})
    `);
    await tx.execute(sql`
      INSERT INTO app.contract_signers (tenant_id, organization_id, request_id, seq,
        party, user_id, name, email, status)
      VALUES (${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${requestId}::uuid, 1,
        'customer', ${userId}::uuid, 'Portal contract signer',
        ${`c17-scope-${contractSequence}@example.test`}, 'pending')
    `);
  });

  return contractId;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: pool });
  fixture = await seedQuotationFixture(db);
  scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };

  const partyB = await createParty(pool, { tenantId: fixture.tenantId, kind: 'customer' });
  await withTx(db, scope, systemActor('c17-portal-contracts-customer'), async (tx) => {
    await tx.execute(sql`
      UPDATE app.parties SET legal_name = 'C17 Scope Customer',
        address_line = 'Ring Road', address_city = 'Kathmandu'
      WHERE tenant_id = ${fixture.tenantId}::uuid AND id = ${partyB.partyId}::uuid
    `);
    await tx.execute(
      sql`INSERT INTO app.customers (id, tenant_id) VALUES (${partyB.partyId}::uuid, ${fixture.tenantId}::uuid)`,
    );
  });
  const { rows: staffIdentity } = await ownerPool.query<{ id: string }>(
    'SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND party_id = $2 AND kind = $3',
    [fixture.tenantId, fixture.customerPartyId, 'customer'],
  );
  const idpOrgA = staffIdentity[0]?.id;
  if (idpOrgA === undefined)
    throw new Error('Expected the fixture customer identity organization.');
  const [userAResult, userBResult] = await Promise.all([
    createPortalUser(pool, { tenantId: fixture.tenantId, idpOrgId: idpOrgA }),
    createPortalUser(pool, { tenantId: fixture.tenantId, idpOrgId: partyB.idpOrgId }),
  ]);

  customerA = {
    userId: userAResult.userId,
    zitadelUserId: `z-${userAResult.userId}`,
    ...scope,
    orgKind: 'customer',
    partyId: fixture.customerPartyId,
    idpOrgId: idpOrgA,
    roles: ['customer_user'],
    departmentId: null,
    status: 'active',
    grants,
  };
  customerB = {
    userId: userBResult.userId,
    zitadelUserId: `z-${userBResult.userId}`,
    ...scope,
    orgKind: 'customer',
    partyId: partyB.partyId,
    idpOrgId: partyB.idpOrgId,
    roles: ['customer_user'],
    departmentId: null,
    status: 'active',
    grants,
  };

  templateId = randomUUID();
  await withTx(db, scope, systemActor('c17-portal-contracts-template'), (tx) =>
    tx.execute(sql`
      INSERT INTO app.document_templates (id, tenant_id, organization_id, document_type, contract_type,
        name, status, layout, blocks, signature_block, published_at, wording_confirmed_at, wording_confirmed_by)
      VALUES (${templateId}::uuid, ${scope.tenantId}::uuid, ${scope.organizationId}::uuid,
        'contract', 'nda', 'C17 portal scope', 'published', 'banded', '[]'::jsonb,
        ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb, now(), now(), ${fixture.ownerUserId}::uuid)
    `),
  );
  service = new PortalContractsService(
    db,
    new PortalCaller(),
    {} as DocumentsService,
    new InAppESign(new AuditService(db)),
  );
  const partyAId = customerA.partyId;
  const partyBId = customerB.partyId;
  if (partyAId === null || partyBId === null)
    throw new Error('Expected both portal users to have a party.');
  await signingWorld(partyAId, customerA.userId);
  await signingWorld(partyBId, customerB.userId);
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('C17 portal contracts scope', () => {
  it("P7 shows each customer only its company's contract", async () => {
    const first = await asCaller(customerA, () => service.list({ page: 1, limit: 25 }));
    const second = await asCaller(customerB, () => service.list({ page: 1, limit: 25 }));

    expect(first.total).toBe(1);
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]?.id).not.toBe(second.rows[0]?.id);
    expect(second.total).toBe(1);
    expect(second.rows).toHaveLength(1);
  });
});
