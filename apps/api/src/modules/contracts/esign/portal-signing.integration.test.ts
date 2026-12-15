import 'reflect-metadata';

import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { CONTRACT_CONSENT_TEXT_VERSION, DEFAULT_TEMPLATE_SIGNATURE_BLOCK } from '@bos/contracts';
import { createParty, createPortalUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { FieldKeyring, type CoreConfig } from '../../../platform/config/config';
import { FieldCipher } from '../../../platform/crypto/field-cipher';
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
import { ContractSignerOwnerPolicy } from './signer-owner.policy';
import { PortalContractSignService } from './portal-contract-sign.service';
import { hashSigningCode } from './signing-code';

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
let signerId: string;
let templateId: string;
let service: PortalContractsService;
let signing: PortalContractSignService;
let cipher: FieldCipher;
let settingVersion = 0;
let flowSequence = 80_000;
let clockNow = new Date('2026-12-14T12:00:00.000Z');

const SIGNING_CODE = '480913';
const DOCUMENT_SHA256 = createHash('sha256').update('signed source').digest('hex');
const mailer = {
  send: vi.fn((_message: { to: string; subject: string; text: string; html: string }) =>
    Promise.resolve({ providerMessageId: 'c16-test-message' }),
  ),
};
const notify = {
  notifyUser: vi.fn().mockResolvedValue(undefined),
  notifyRole: vi.fn().mockResolvedValue(undefined),
  notifyEmail: vi.fn().mockResolvedValue(undefined),
  nudge: vi.fn().mockResolvedValue(undefined),
};

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const grants = new Map([
  ['portal.contract.read', 'customer_org'],
  ['portal.contract.sign', 'customer_org'],
]) as Principal['grants'];

function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore(
    `c16-${randomUUID()}`,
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
    { ip: '203.0.113.15', userAgent: 'C16 integration test' },
  );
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

async function setSigningSwitch(enabled: boolean): Promise<void> {
  settingVersion += 1;
  await withTx(db, scopeA, systemActor('c16-portal-signing-switch'), (tx) =>
    tx.execute(sql`
      INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
      VALUES (${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid,
              'outbound.contract_signing', ${settingVersion}, ${JSON.stringify(enabled)}::jsonb)`),
  );
}

async function seedSigningFlow(): Promise<{
  contractId: string;
  requestId: string;
  signerId: string;
}> {
  flowSequence += 1;
  const contract = randomUUID();
  const version = randomUUID();
  const request = randomUUID();
  const signer = randomUUID();
  const now = new Date(clockNow);
  const seq = 80_000 + flowSequence;
  const snapshot = {
    templateId,
    name: 'C16 portal signing',
    layout: 'banded',
    blocks: [],
    signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
    takenAt: now.toISOString(),
  };

  await withTx(db, scopeA, systemActor('c16-portal-signing-seed'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.contracts (id, tenant_id, organization_id, number, seq, fiscal_year,
        contract_type, customer_party_id, title, owner_user_id, created_by)
       VALUES (${contract}::uuid, ${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid,
        ${`CON-C16-PORTAL-${seq}`}, ${seq}, '2083/84', 'nda', ${fixture.customerPartyId}::uuid,
        'Portal signing lifecycle test', ${fixture.ownerUserId}::uuid, ${fixture.ownerUserId}::uuid)`);
    await tx.execute(sql`
      INSERT INTO app.contract_versions (id, tenant_id, organization_id, contract_id, version_no,
        status, template_id, template_snapshot, clauses, created_by)
       VALUES (${version}::uuid, ${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid,
        ${contract}::uuid, 1, 'draft', ${templateId}::uuid, ${JSON.stringify(snapshot)}::jsonb,
        '[]'::jsonb, ${fixture.ownerUserId}::uuid)`);
    await tx.execute(sql`
      UPDATE app.contracts SET current_version_id = ${version}::uuid
       WHERE tenant_id = ${scopeA.tenantId}::uuid AND organization_id = ${scopeA.organizationId}::uuid
         AND id = ${contract}::uuid`);
    await tx.execute(sql`
      UPDATE app.contract_versions SET status = 'approved', render_state = 'rendered',
        rendered_sha256 = sha256('signed source'::bytea), content_sha256 = sha256('signed source'::bytea)
       WHERE id = ${version}::uuid`);
    await tx.execute(
      sql`UPDATE app.contract_versions SET status = 'out_for_signature' WHERE id = ${version}::uuid`,
    );
    await tx.execute(sql`
      INSERT INTO app.contract_signature_requests (id, tenant_id, organization_id,
        contract_version_id, document_sha256, expires_at, sent_by)
       VALUES (${request}::uuid, ${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid,
        ${version}::uuid, sha256('signed source'::bytea), ${new Date(now.getTime() + 86_400_000)},
        ${fixture.ownerUserId}::uuid)`);
    await tx.execute(sql`
      INSERT INTO app.contract_signers (id, tenant_id, organization_id, request_id, seq,
        party, user_id, name, email, status)
       VALUES (${signer}::uuid, ${scopeA.tenantId}::uuid, ${scopeA.organizationId}::uuid,
        ${request}::uuid, 1, 'customer', ${portalA.userId}::uuid, 'Portal signer',
        'portal-signer@example.test', 'pending')`);
  });

  return { contractId: contract, requestId: request, signerId: signer };
}

async function expectHttpFailure(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(HttpException);
  const exception = caught as HttpException;
  expect(exception.getStatus()).toBe(status);
  expect(exception.getResponse()).toMatchObject({ code });
}

function typedSignature(code = SIGNING_CODE) {
  return {
    code,
    method: 'typed',
    typedName: 'Portal Signer',
    consent: true,
    consentTextVersion: CONTRACT_CONSENT_TEXT_VERSION,
    documentSha256: DOCUMENT_SHA256,
  };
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
  cipher = new FieldCipher(new FieldKeyring('c16', 'c16', new Map([['c16', randomBytes(32)]])));
  signing = new PortalContractSignService(
    db,
    new PortalCaller(),
    esign,
    audit,
    notify as never,
    {} as DocumentsService,
    cipher,
    {
      WORKSPACE_PUBLIC_URL: 'https://workspace.example.test',
      PORTAL_PUBLIC_URL: 'https://portal.example.test',
    } as CoreConfig,
    service,
    mailer,
    () => SIGNING_CODE,
    () => new Date(clockNow),
  );

  templateId = randomUUID();
  const contract = randomUUID();
  const version = randomUUID();
  requestId = randomUUID();
  contractId = contract;
  signerId = randomUUID();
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
  await setSigningSwitch(true);
});

afterAll(async () => {
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  clockNow = new Date('2026-12-14T12:00:00.000Z');
  mailer.send.mockClear();
  await setSigningSwitch(true);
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

describe('portal signing code lifecycle', () => {
  it('P11 scopes signature-image ownership to the signer and tenant', async () => {
    const policy = new ContractSignerOwnerPolicy(db);
    const owned = await policy.resource(scopeA, signerId);
    expect(owned).toMatchObject({
      tenantId: scopeA.tenantId,
      organizationId: scopeA.organizationId,
      ownerUserId: fixture.ownerUserId,
      customerPartyId: portalA.partyId,
    });
    expect(await policy.canAttach(scopeA, signerId)).toBe(true);
    expect(await policy.resource(scopeB, signerId)).toBeNull();
    expect(await policy.canAttach(scopeB, signerId)).toBe(false);
  });

  it('P4 sends a one-time code, stores only its fingerprint, and signs with request IP evidence', async () => {
    const flow = await seedSigningFlow();
    const sent = await asCaller(portalA, () => signing.requestCode(flow.contractId, {}));
    expect(sent.sentTo).toBe('po…@example.test');
    expect(sent.sentTo).not.toContain(SIGNING_CODE);
    const email = mailer.send.mock.calls[0]?.[0];
    expect(email?.text).toContain(SIGNING_CODE);

    const { rows: beforeRows } = await withTx(
      db,
      scopeA,
      systemActor('c16-portal-code-hash-check'),
      (tx) =>
        tx.execute<{ code_hash: Buffer }>(sql`
        SELECT code_hash FROM app.contract_signers
         WHERE tenant_id = ${scopeA.tenantId}::uuid AND organization_id = ${scopeA.organizationId}::uuid
           AND id = ${flow.signerId}::uuid`),
      READ_ONLY,
    );
    expect(beforeRows[0]?.code_hash).toEqual(hashSigningCode(cipher, flow.signerId, SIGNING_CODE));
    expect(beforeRows[0]?.code_hash.toString('utf8')).not.toContain(SIGNING_CODE);

    const signed = await asCaller(portalA, () => signing.sign(flow.contractId, typedSignature()));
    expect(signed.state).toBe('signed');
    const { rows } = await withTx(
      db,
      scopeA,
      systemActor('c16-portal-signed-evidence'),
      (tx) =>
        tx.execute<{
          status: string;
          code_hash: Buffer | null;
          auth_time: Date | null;
          ip: string | null;
          user_agent: string | null;
        }>(sql`
          SELECT status, code_hash, auth_time, ip, user_agent
            FROM app.contract_signers
           WHERE tenant_id = ${scopeA.tenantId}::uuid AND organization_id = ${scopeA.organizationId}::uuid
             AND id = ${flow.signerId}::uuid`),
      READ_ONLY,
    );
    expect(rows[0]).toMatchObject({
      status: 'signed',
      code_hash: null,
      auth_time: null,
      ip: '203.0.113.15',
      user_agent: 'C16 integration test',
    });
    const { rows: eventRows } = await withTx(
      db,
      scopeA,
      systemActor('c16-portal-signed-event-check'),
      (tx) =>
        tx.execute<{ kinds: string[] }>(sql`
        SELECT array_agg(kind ORDER BY at) AS kinds FROM app.contract_signature_events
         WHERE tenant_id = ${scopeA.tenantId}::uuid AND organization_id = ${scopeA.organizationId}::uuid
           AND request_id = ${flow.requestId}::uuid`),
      READ_ONLY,
    );
    expect(eventRows[0]?.kinds).toContain('code_sent');
    expect(eventRows[0]?.kinds).toContain('signed');

    const { rows: leakedEvents } = await withTx(
      db,
      scopeA,
      systemActor('c16-portal-no-code-event-leak'),
      (tx) =>
        tx.execute<{ leaked: boolean }>(sql`
        SELECT EXISTS (
          SELECT 1 FROM app.contract_signature_events
           WHERE tenant_id = ${scopeA.tenantId}::uuid AND organization_id = ${scopeA.organizationId}::uuid
             AND request_id = ${flow.requestId}::uuid AND payload::text LIKE ${`%${SIGNING_CODE}%`}
        ) AS leaked`),
      READ_ONLY,
    );
    expect(leakedEvents[0]?.leaked).toBe(false);
    const auditLeak = await ownerPool.query<{ leaked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM audit.audit_events
          WHERE tenant_id = $1::uuid AND organization_id = $2::uuid
            AND entity_type = 'contract_signature_requests' AND entity_id = $3
            AND (coalesce(before::text, '') || coalesce(after::text, '') || coalesce(meta::text, '')) LIKE $4
       ) AS leaked`,
      [scopeA.tenantId, scopeA.organizationId, flow.requestId, `%${SIGNING_CODE}%`],
    );
    expect(auditLeak.rows[0]?.leaked).toBe(false);
    const { rows: leakedOutbox } = await withTx(
      db,
      scopeA,
      systemActor('c16-portal-no-code-outbox-leak'),
      (tx) =>
        tx.execute<{ total: number }>(sql`
          SELECT count(*)::int AS total FROM app.outbox
           WHERE tenant_id = ${scopeA.tenantId}::uuid AND organization_id = ${scopeA.organizationId}::uuid
             AND (body_text || coalesce(body_html, '')) LIKE ${`%${SIGNING_CODE}%`}`),
      READ_ONLY,
    );
    expect(leakedOutbox[0]?.total).toBe(0);
  });

  it('P5 counts wrong codes and locks the signer at the configured attempt limit', async () => {
    const flow = await seedSigningFlow();
    await asCaller(portalA, () => signing.requestCode(flow.contractId, {}));
    for (let attempt = 1; attempt < 5; attempt += 1) {
      await expectHttpFailure(
        asCaller(portalA, () => signing.sign(flow.contractId, typedSignature('111111'))),
        409,
        'signing_code_invalid',
      );
    }
    await expectHttpFailure(
      asCaller(portalA, () => signing.sign(flow.contractId, typedSignature('111111'))),
      429,
      'signing_code_locked',
    );
    await expectHttpFailure(
      asCaller(portalA, () => signing.sign(flow.contractId, typedSignature())),
      429,
      'signing_code_locked',
    );
  });

  it('P6 requires a requested, unexpired code', async () => {
    const flow = await seedSigningFlow();
    await expectHttpFailure(
      asCaller(portalA, () => signing.sign(flow.contractId, typedSignature())),
      409,
      'signing_code_required',
    );
    await asCaller(portalA, () => signing.requestCode(flow.contractId, {}));
    clockNow = new Date(clockNow.getTime() + 11 * 60_000);
    await expectHttpFailure(
      asCaller(portalA, () => signing.sign(flow.contractId, typedSignature())),
      409,
      'signing_code_expired',
    );
  });

  it('P7 enforces resend delay and the company switch', async () => {
    const flow = await seedSigningFlow();
    await asCaller(portalA, () => signing.requestCode(flow.contractId, {}));
    clockNow = new Date(clockNow.getTime() + 30_000);
    await expectHttpFailure(
      asCaller(portalA, () => signing.requestCode(flow.contractId, {})),
      429,
      'signing_code_too_soon',
    );
    await setSigningSwitch(false);
    await expectHttpFailure(
      asCaller(portalA, () => signing.requestCode(flow.contractId, {})),
      409,
      'signing_switched_off',
    );
  });

  it('P8 rolls back code state when delivery fails and redacts provider errors', async () => {
    const flow = await seedSigningFlow();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    mailer.send.mockRejectedValueOnce(new Error('smtp rejected'));
    try {
      await expectHttpFailure(
        asCaller(portalA, () => signing.requestCode(flow.contractId, {})),
        503,
        'unavailable',
      );
      const { rows } = await withTx(
        db,
        scopeA,
        systemActor('c16-portal-failed-send-rollback'),
        (tx) =>
          tx.execute<{ code_hash: Buffer | null; sent_at: Date | null }>(sql`
            SELECT code_hash, code_sent_at AS sent_at FROM app.contract_signers
             WHERE tenant_id = ${scopeA.tenantId}::uuid AND organization_id = ${scopeA.organizationId}::uuid
               AND id = ${flow.signerId}::uuid`),
        READ_ONLY,
      );
      expect(rows[0]).toMatchObject({ code_hash: null, sent_at: null });
      const { rows: sentEvents } = await withTx(
        db,
        scopeA,
        systemActor('c16-portal-failed-send-event-rollback'),
        (tx) =>
          tx.execute<{ total: number }>(sql`
            SELECT count(*)::int AS total FROM app.contract_signature_events
             WHERE tenant_id = ${scopeA.tenantId}::uuid AND organization_id = ${scopeA.organizationId}::uuid
               AND request_id = ${flow.requestId}::uuid AND kind = 'code_sent'`),
        READ_ONLY,
      );
      expect(sentEvents[0]?.total).toBe(0);
      const auditEvents = await ownerPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM audit.audit_events
          WHERE tenant_id = $1::uuid AND organization_id = $2::uuid
            AND entity_type = 'contract_signature_requests' AND entity_id = $3
            AND action = 'contract_signature.code_sent'`,
        [scopeA.tenantId, scopeA.organizationId, flow.requestId],
      );
      expect(auditEvents.rows[0]?.total).toBe(0);
      expect(warn.mock.calls.flat().join(' ')).not.toContain(SIGNING_CODE);
    } finally {
      warn.mockRestore();
    }
  });
});
