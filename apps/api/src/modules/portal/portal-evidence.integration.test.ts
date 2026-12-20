// Integration test of the customer's evidence files in the portal (C28, US-219) on a real database (Testcontainers):
// PortalEvidenceService and PortalRespondService over the real respond store, the real outcome core, a real
// DocumentsService (disk storage on a temp dir, the real AuthzService, the real `evidence` owner policy, the real
// ScanProcessor against the fake clamd) and a real PortalService for the view. Upload calls run inside a request store
// bound to the customer's principal, as the tenancy interceptor binds it: DocumentsService asks the owner policy's
// portal hook with that principal. Fakes: notify (a spy) and the BullMQ scan queue (the test hands the captured job to
// the processor).
// A foreign customer is always a 404 here (R-82): the cross-tenant suite has no portal actor, so these tests prove it.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/portal/portal-evidence.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { type EvidencePolicy, type Permission, type Scope } from '@bos/contracts';
import {
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
  quotationEvidenceFiles,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Request } from 'express';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { RoleCache } from '../../platform/authz/role-cache';
import type { Db } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { ClamdClient } from '../../platform/documents/clamd.client';
import type { ScanJobData } from '../../platform/documents/documents.ports';
import { DocumentsService } from '../../platform/documents/documents.service';
import { eicarBytes, startFakeClamd, type FakeClamd } from '../../platform/documents/fake-clamd';
import { ScanProcessor } from '../../platform/documents/scan.processor';
import { SignedLinks, type LinkStore } from '../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../platform/documents/storage.adapter';
import type { NotifyService } from '../../platform/notify/notify.service';
import { SettingsService } from '../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import {
  drizzleEvidenceRecordLoader,
  drizzleEvidenceReferenceLoader,
  EvidenceOwnerPolicy,
} from '../evidence/evidence-owner.policy';
import { OpportunitiesService } from '../opportunities/opportunities.service';
import { readEvidenceState } from '../quotations/outcome/evidence-state';
import { QuotationOutcomeService } from '../quotations/outcome/quotation-outcome.service';
import { PortalEvidenceService } from './portal-evidence.service';
import { PortalRespondService } from './portal-respond.service';
import { PortalService } from './portal.service';
import { DrizzlePortalQuotationStore, DrizzlePortalRespondStore } from './portal.store';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SIGNING_SECRET = 'an-integration-test-secret-of-32-plus-chars';
const ADDRESS = { line: 'Durbar Marg 1', city: 'Kathmandu', country: 'NP' } as const;
/** Inside the seeded validity (issue 2026-11-09, valid until 2026-12-09): 2026-11-10 in Kathmandu. */
const NOW = new Date('2026-11-10T06:00:00Z');
const clock = () => NOW;
const PDF = () => Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
/** A PDF that carries the EICAR test string, so the fake clamd reports it. */
const INFECTED_PDF = () => Buffer.concat([PDF(), Buffer.alloc(200, 0x20), eicarBytes()]);

class MemoryLinkStore implements LinkStore {
  claim(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let pool: Pool;
/** The schema owner: the app role cannot read audit.audit_events. */
let ownerPool: Pool;
let db: Db;
let settings: SettingsService;
let outcomes: QuotationOutcomeService;
let storageRoot: string;
let documents: DocumentsService;
let processor: ScanProcessor;
let fakeClamd: FakeClamd;

const queue = { add: vi.fn().mockResolvedValue({}) };
const notify = {
  notifyUser: vi.fn(() => Promise.resolve()),
  notifyRole: vi.fn(() => Promise.resolve()),
  nudge: vi.fn(() => Promise.resolve()),
};

const seedActor = () => systemActor('portal-evidence-test-seed');

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('expected a row');
  return row;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  pool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  pool.on('error', () => undefined);
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: pool });
  settings = new SettingsService(db);
  const audit = new AuditService(db);
  // markWon reads neither authz nor the caller: it is a system move inside the outcome's transaction.
  const opportunities = new OpportunitiesService(db, {} as never, audit, {} as never, {} as never);
  outcomes = new QuotationOutcomeService(
    settings,
    opportunities,
    notify as unknown as NotifyService,
    audit,
    clock,
  );

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-portal-evidence-it-'));
  const storage = new DiskStorageAdapter(storageRoot);
  documents = new DocumentsService(
    db,
    storage,
    new SignedLinks(SIGNING_SECRET, new MemoryLinkStore(), () => Date.now()),
    queue as unknown as Queue,
    // The real decision: a customer holds no documents.upload, so only the evidence policy's portal hook lets it in.
    new AuthzService(db, {} as RoleCache),
    audit,
  );
  documents.registerOwner(
    new EvidenceOwnerPolicy(drizzleEvidenceRecordLoader(db), drizzleEvidenceReferenceLoader(db)),
  );
  fakeClamd = await startFakeClamd();
  processor = new ScanProcessor(
    db,
    storage,
    new ClamdClient({ host: fakeClamd.host, port: fakeClamd.port, timeoutMs: 5_000 }),
    audit,
    { notifyUser: vi.fn().mockResolvedValue(undefined) },
  );
});

afterAll(async () => {
  await fakeClamd?.close();
  await pool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------- seed

interface World {
  tenantId: string;
  entityA: string;
  scopeA: TxScope;
  /** The tenant's staff IdP org, for a staff user. */
  staffIdpOrgId: string;
  /** The caller's party and its IdP org. */
  partyP: string;
  idpOrgP: string;
  /** Another customer of the same tenant. */
  partyQ: string;
  idpOrgQ: string;
  taxCodeId: string;
}

async function seedCustomer(scope: TxScope, name: string) {
  const party = await createParty(pool, { tenantId: scope.tenantId, kind: 'customer' });
  await withTx(db, scope, seedActor(), async (tx) => {
    await tx.execute(sql`
      UPDATE app.parties
         SET legal_name = ${name}, address_line = ${ADDRESS.line}, address_city = ${ADDRESS.city}
       WHERE id = ${party.partyId}::uuid AND tenant_id = ${scope.tenantId}::uuid`);
    await tx.execute(sql`
      INSERT INTO app.customers (id, tenant_id)
      VALUES (${party.partyId}::uuid, ${scope.tenantId}::uuid)`);
  });
  return party;
}

async function seedWorld(): Promise<World> {
  const { tenantId, organizationId: entityA, idpOrgId } = await createTenantWithEntity(pool);
  const scopeA: TxScope = { tenantId, organizationId: entityA };
  const p = await seedCustomer(scopeA, 'Himal Traders');
  const q = await seedCustomer(scopeA, 'Other Buyer');
  const taxCodeId = await withTx(db, scopeA, seedActor(), async (tx) => {
    const taxCode = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
      VALUES (${tenantId}::uuid, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2026-01-01') RETURNING id`);
    await settings.set(tx, 'entity.address', ADDRESS);
    await settings.set(tx, 'entity.pan_vat_no', '301234567');
    return first(taxCode.rows).id;
  });
  return {
    tenantId,
    entityA,
    scopeA,
    staffIdpOrgId: idpOrgId,
    partyP: p.partyId,
    idpOrgP: p.idpOrgId,
    partyQ: q.partyId,
    idpOrgQ: q.idpOrgId,
    taxCodeId,
  };
}

interface Seeded {
  quotationId: string;
  versionId: string;
  number: string;
}

/** One quotation of `party` with one version, moved to `status` as the app does (as portal.integration.test.ts). */
async function seedQuotation(w: World, party: string, status: 'draft' | 'sent'): Promise<Seeded> {
  const number = `QT-${randomUUID().slice(0, 8)}`;
  return withTx(db, w.scopeA, seedActor(), async (tx) => {
    const opp = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, stage)
      VALUES (${w.tenantId}::uuid, ${w.entityA}::uuid, ${`DEAL-${randomUUID().slice(0, 8)}`},
              'Solar', ${party}::uuid, ${status === 'sent' ? 'quotation_sent' : 'qualified'})
      RETURNING id`);
    const quotation = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
      VALUES (${w.tenantId}::uuid, ${w.entityA}::uuid, ${number}, ${party}::uuid,
              ${first(opp.rows).id}::uuid) RETURNING id`);
    const quotationId = first(quotation.rows).id;
    const version = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.quotation_versions
        (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until, scope,
         delivery_timeline, payment_schedule, subtotal, discount_amount, taxable_amount, tax_amount, total)
      VALUES (${w.tenantId}::uuid, ${w.entityA}::uuid, ${quotationId}::uuid, 1, 'NPR', '2026-11-09', '2026-12-09',
              'Supply and install 12 panels', '6 weeks',
              ${JSON.stringify([{ label: 'Advance', percent: '100' }])}::jsonb, 1000, 0, 1000, 130, 1130)
      RETURNING id`);
    const versionId = first(version.rows).id;
    await tx.execute(sql`
      INSERT INTO app.quotation_lines
        (tenant_id, organization_id, version_id, line_no, description, uom, quantity, unit_price, tax_code_id,
         gross, discount_alloc, taxable)
      VALUES (${w.tenantId}::uuid, ${w.entityA}::uuid, ${versionId}::uuid, 1, 'Solar panel', 'pcs', 1, 1000,
              ${w.taxCodeId}::uuid, 1000, 0, 1000)`);
    await tx.execute(sql`
      INSERT INTO app.quotation_tax_summary
        (tenant_id, organization_id, version_id, tax_code_id, label, rate, base, tax)
      VALUES (${w.tenantId}::uuid, ${w.entityA}::uuid, ${versionId}::uuid, ${w.taxCodeId}::uuid, 'VAT', 13, 1000, 130)`);
    if (status === 'sent') {
      await tx.execute(sql`
        UPDATE app.quotation_versions
           SET status = 'submitted', submitted_at = now(), fx_rate = 1, amount_npr = total,
               npr_taxable_amount = taxable_amount, content_sha256 = decode(repeat('ab', 32), 'hex'),
               snapshot_sha256 = decode(repeat('ab', 32), 'hex')
         WHERE id = ${versionId}::uuid`);
      await tx.execute(
        sql`UPDATE app.quotation_versions SET status = 'approved', approved_at = now() WHERE id = ${versionId}::uuid`,
      );
      await tx.execute(
        sql`UPDATE app.quotation_versions SET status = 'sent', sent_at = now() WHERE id = ${versionId}::uuid`,
      );
    }
    return { quotationId, versionId, number };
  });
}

function customerOf(w: World, party: string, userId: string = randomUUID()): Principal {
  return {
    userId,
    zitadelUserId: `zitadel-${userId}`,
    tenantId: w.tenantId,
    organizationId: w.entityA,
    orgKind: 'customer',
    partyId: party,
    idpOrgId: randomUUID(),
    roles: ['customer_user'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>([
      ['portal.quotation.read', 'customer_org'],
      ['portal.quotation.respond', 'customer_org'],
      ['portal.document.upload', 'customer_org'],
    ]),
  };
}

/** A customer of `party` with a real app.users row (the acceptance, the files and the documents reference it). */
async function portalCustomer(w: World, party = w.partyP): Promise<Principal> {
  const idpOrgId = party === w.partyP ? w.idpOrgP : w.idpOrgQ;
  const { userId } = await createPortalUser(pool, { tenantId: w.tenantId, idpOrgId });
  return customerOf(w, party, userId);
}

/** The same caller without `portal.document.upload`. */
function withoutUpload(p: Principal): Principal {
  const grants = new Map(p.grants);
  grants.delete('portal.document.upload');
  return { ...p, grants };
}

/** Runs `fn` as the HTTP request of `p`, as the tenancy interceptor binds it. */
function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('it-correlation', () => {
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

const actorOf = (p: Principal): Actor => ({
  kind: 'user',
  id: p.userId,
  correlationId: `req-${randomUUID()}`,
});

function serviceFor(p: Principal): PortalService {
  return new PortalService(
    { current: () => p },
    new DrizzlePortalQuotationStore(db),
    documents,
    settings,
  );
}

function respondFor(p: Principal): PortalRespondService {
  const actor = actorOf(p);
  return new PortalRespondService(
    db,
    { current: () => p },
    { current: () => actor },
    new DrizzlePortalRespondStore(),
    outcomes,
    notify as unknown as NotifyService,
    clock,
  );
}

function evidenceFor(p: Principal): PortalEvidenceService {
  const actor = actorOf(p);
  return new PortalEvidenceService(
    db,
    { current: () => p },
    { current: () => actor },
    new DrizzlePortalRespondStore(),
    documents,
    new AuditService(db),
    notify as unknown as NotifyService,
    serviceFor(p),
  );
}

/** A raw PUT body as Express hands it to the handler: the request stream itself. */
const rawRequest = (bytes: Buffer) => Readable.from(bytes) as unknown as Request;

/** The document version each upload created, by document id, for the scan. */
const uploadedVersion = new Map<string, string>();

/** Declares then sends one file to the version's evidence, as `p`. Returns the document id. */
async function uploadAs(p: Principal, versionId: string, bytes = PDF()): Promise<string> {
  const service = evidenceFor(p);
  const created = await asCaller(p, () =>
    service.createUpload(versionId, {
      filename: 'po.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: bytes.length,
    }),
  );
  await asCaller(p, () =>
    service.receiveUpload(
      versionId,
      created.documentId,
      created.versionId,
      rawRequest(bytes),
      bytes.length,
    ),
  );
  uploadedVersion.set(created.documentId, created.versionId);
  return created.documentId;
}

/** Runs the scan the upload queued, through the real processor (which asks fake-clamd). */
async function scan(documentId: string): Promise<string> {
  const versionId = uploadedVersion.get(documentId);
  const call = queue.add.mock.calls.find((c) => (c[1] as ScanJobData).versionId === versionId);
  if (call === undefined) throw new Error(`no scan was queued for ${documentId}`);
  return processor.scanVersion(call[1] as ScanJobData, true);
}

async function setPolicy(w: World, policy: EvidencePolicy): Promise<void> {
  await withTx(db, w.scopeA, seedActor(), (tx) =>
    settings.set(tx, 'sales.evidence_policy', policy),
  );
}

/** The portal files of a version, read inside the tenant (the table has the row rule). */
function fileRows(w: World, versionId: string) {
  return withTx(
    db,
    w.scopeA,
    seedActor(),
    async (tx) =>
      await tx
        .select()
        .from(quotationEvidenceFiles)
        .where(eq(quotationEvidenceFiles.versionId, versionId)),
    READ_ONLY,
  );
}

async function failure(promise: Promise<unknown>): Promise<{ status: number; code: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse();
      return {
        status: error.getStatus(),
        code: typeof body === 'object' && 'code' in body ? body.code : undefined,
      };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

async function acceptanceCount(versionId: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    'SELECT count(*) AS n FROM app.quotation_acceptances WHERE version_id = $1',
    [versionId],
  );
  return Number(first(rows).n);
}

async function documentRow(documentId: string) {
  const { rows } = await pool.query<{ owner_type: string; owner_id: string }>(
    'SELECT owner_type, owner_id FROM app.documents WHERE id = $1',
    [documentId],
  );
  return first(rows);
}

const SIGNED = { acceptedByName: 'Ram Thapa', confirm: true };
const key = () => `key-${randomUUID()}`;

describe('evidence uploads (C28)', () => {
  it('the customer uploads a file to its sent version and reads its scan state', async () => {
    const w = await seedWorld();
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');

    const doc = await uploadAs(customer, sent.versionId);
    expect(await documentRow(doc)).toEqual({ owner_type: 'evidence', owner_id: sent.versionId });
    const service = evidenceFor(customer);
    expect(await service.uploadStatus(sent.versionId, doc)).toMatchObject({
      documentId: doc,
      status: 'quarantined',
      scannedAt: null,
    });
    expect(await scan(doc)).toBe('clean');
    expect(await service.uploadStatus(sent.versionId, doc)).toMatchObject({ status: 'clean' });
  });

  it('another customer, a draft and an unknown id get 404; a confirmed order closes the version', async () => {
    const w = await seedWorld();
    const customer = await portalCustomer(w);
    const stranger = await portalCustomer(w, w.partyQ);
    const sent = await seedQuotation(w, w.partyP, 'sent');
    const declared = { filename: 'po.pdf', declaredMime: 'application/pdf', sizeBytes: 10 };
    const create = (p: Principal, versionId: string) =>
      failure(asCaller(p, () => evidenceFor(p).createUpload(versionId, declared)));
    const notFound = { status: 404, code: 'not_found' };

    expect(await create(stranger, sent.versionId)).toEqual(notFound);
    const draft = await seedQuotation(w, w.partyP, 'draft');
    expect(await create(customer, draft.versionId)).toEqual(notFound);
    expect(await create(customer, randomUUID())).toEqual(notFound);
    const doc = await uploadAs(customer, sent.versionId);
    expect(
      await failure(
        asCaller(stranger, () => evidenceFor(stranger).uploadStatus(sent.versionId, doc)),
      ),
    ).toEqual(notFound);

    await respondFor(customer).accept(sent.versionId, key(), SIGNED);
    await withTx(db, w.scopeA, seedActor(), (tx) =>
      tx.execute(sql`
        UPDATE app.sales_orders
           SET status = 'confirmed', number = ${`SO-2083/84-${randomUUID().slice(0, 8)}`}, seq = 1,
               fiscal_year = '2083/84', confirmed_at = now()
         WHERE quotation_version_id = ${sent.versionId}::uuid`),
    );
    expect((await create(customer, sent.versionId)).status).toBe(409);
  });
});
describe('accept with evidence (C28)', () => {
  it('accepts with a purchase order under the purchase_order policy; evidence waits for staff', async () => {
    notify.notifyRole.mockClear();
    const w = await seedWorld();
    await setPolicy(w, 'purchase_order');
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');
    const doc = await uploadAs(customer, sent.versionId);
    await scan(doc);

    const answer = await respondFor(customer).accept(sent.versionId, key(), {
      ...SIGNED,
      evidence: [
        { kind: 'purchase_order', documentIds: [doc], reference: 'PO-77', date: '2026-12-01' },
      ],
    });
    expect(answer).toMatchObject({ id: sent.versionId, status: 'accepted' });
    const state = await withTx(
      db,
      w.scopeA,
      seedActor(),
      (tx) => readEvidenceState(tx, w.scopeA, sent.versionId),
      READ_ONLY,
    );
    expect(state?.status).toBe('pending');
    expect([...(state?.kinds ?? [])].sort()).toEqual(['purchase_order', 'signed_quote']);
    expect(state?.documentIds).toContain(doc);
    expect(await fileRows(w, sent.versionId)).toMatchObject([
      { documentId: doc, kind: 'purchase_order', reference: 'PO-77', evidenceDate: '2026-12-01' },
    ]);
    expect(notify.notifyRole).toHaveBeenCalledWith(
      expect.anything(),
      'finance',
      expect.objectContaining({
        dedupeKey: `quotation.po_uploaded:${sent.versionId}:${doc}`,
        title: expect.stringMatching(/uploaded a file for quotation QT-/) as string,
        link: `/quotations/${sent.quotationId}`,
      }),
    );
  });

  it('accepts without the files the policy wants (as built) and says what is still needed', async () => {
    const w = await seedWorld();
    await setPolicy(w, 'purchase_order');
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');

    await expect(respondFor(customer).accept(sent.versionId, key(), SIGNED)).resolves.toMatchObject(
      {
        status: 'accepted',
      },
    );
    const view = await serviceFor(customer).get(sent.versionId);
    expect(view.afterAcceptance).toEqual({ status: 'pending', needs: ['purchase_order'] });
    expect(view.evidenceNeeded).toEqual(['purchase_order']);
  });

  it('refuses a file of another quotation with 422 invalid_evidence_document and writes nothing', async () => {
    const w = await seedWorld();
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');
    const other = await seedQuotation(w, w.partyP, 'sent');
    const foreign = await uploadAs(customer, other.versionId);
    await scan(foreign);

    expect(
      await failure(
        respondFor(customer).accept(sent.versionId, key(), {
          ...SIGNED,
          evidence: [{ kind: 'purchase_order', documentIds: [foreign] }],
        }),
      ),
    ).toEqual({ status: 422, code: 'invalid_evidence_document' });
    expect(await acceptanceCount(sent.versionId)).toBe(0);
    expect(await fileRows(w, sent.versionId)).toEqual([]);
  });

  it('refuses an infected file with 409 document_infected; also accepts a file still scanning', async () => {
    const w = await seedWorld();
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');
    const infected = await uploadAs(customer, sent.versionId, INFECTED_PDF());
    expect(await scan(infected)).toBe('infected');

    const withFile = (documentId: string) => ({
      ...SIGNED,
      evidence: [{ kind: 'purchase_order' as const, documentIds: [documentId] }],
    });
    expect(
      await failure(respondFor(customer).accept(sent.versionId, key(), withFile(infected))),
    ).toEqual({ status: 409, code: 'document_infected' });
    expect(await acceptanceCount(sent.versionId)).toBe(0);
    expect(await fileRows(w, sent.versionId)).toEqual([]);

    // The server takes a file still being scanned; the portal form waits for clean itself (AC-8).
    const scanning = await uploadAs(customer, sent.versionId);
    await expect(
      respondFor(customer).accept(sent.versionId, key(), withFile(scanning)),
    ).resolves.toMatchObject({ status: 'accepted' });
    expect(await fileRows(w, sent.versionId)).toMatchObject([{ documentId: scanning }]);
  });

  it('needs portal.document.upload only when evidence is sent', async () => {
    const w = await seedWorld();
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');
    const doc = await uploadAs(customer, sent.versionId);
    await scan(doc);
    const noUpload = respondFor(withoutUpload(customer));

    expect(
      await failure(
        noUpload.accept(sent.versionId, key(), {
          ...SIGNED,
          evidence: [{ kind: 'purchase_order', documentIds: [doc] }],
        }),
      ),
    ).toEqual({ status: 403, code: 'forbidden' });
    expect(await acceptanceCount(sent.versionId)).toBe(0);
    expect(await fileRows(w, sent.versionId)).toEqual([]);
    await expect(noUpload.accept(sent.versionId, key(), SIGNED)).resolves.toMatchObject({
      status: 'accepted',
    });
  });
});
describe('evidence after acceptance and the view (C28)', () => {
  it('adds a missing purchase order after accepting, audits it, notifies once, replays a retried key', async () => {
    const w = await seedWorld();
    await setPolicy(w, 'purchase_order');
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');
    await respondFor(customer).accept(sent.versionId, key(), SIGNED);
    const doc = await uploadAs(customer, sent.versionId);
    await scan(doc);
    notify.nudge.mockClear();

    const service = evidenceFor(customer);
    const KEY = key();
    const body = { evidence: [{ kind: 'purchase_order', documentIds: [doc] }] };
    const expected = {
      evidenceUploaded: [{ kind: 'purchase_order', reference: null, confirmed: false }],
      evidenceNeeded: [],
    };
    await expect(service.add(sent.versionId, KEY, body)).resolves.toMatchObject(expected);
    await expect(service.add(sent.versionId, KEY, body)).resolves.toMatchObject(expected);
    expect(await fileRows(w, sent.versionId)).toHaveLength(1);
    const { rows } = await ownerPool.query<{ entity_type: string }>(
      `SELECT entity_type FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_id = $2 AND action = 'quotation.evidence_uploaded'`,
      [w.tenantId, sent.versionId],
    );
    expect(rows).toEqual([{ entity_type: 'quotation_versions' }]);
    expect(notify.nudge).toHaveBeenCalledTimes(1);
  });

  it('refuses adding on a sent version and after staff confirmed', async () => {
    const w = await seedWorld();
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');
    const body = { evidence: [{ kind: 'purchase_order', documentIds: [randomUUID()] }] };

    expect(await failure(evidenceFor(customer).add(sent.versionId, key(), body))).toEqual({
      status: 409,
      code: 'quotation_not_accepted',
    });

    await respondFor(customer).accept(sent.versionId, key(), SIGNED);
    const { userId: staffId } = await createStaffUser(pool, {
      tenantId: w.tenantId,
      organizationId: w.entityA,
      idpOrgId: w.staffIdpOrgId,
    });
    await withTx(
      db,
      w.scopeA,
      { kind: 'user', id: staffId, correlationId: `staff-${randomUUID()}` },
      (tx) =>
        outcomes.confirmEvidence(tx, {
          quotationId: sent.quotationId,
          versionId: sent.versionId,
          actorUserId: staffId,
          evidenceKinds: ['signed_quote'],
          evidenceDocumentIds: [],
        }),
    );
    expect(await failure(evidenceFor(customer).add(sent.versionId, key(), body))).toEqual({
      status: 409,
      code: 'evidence_already_confirmed',
    });
  });

  it('the add route also needs portal.document.upload', async () => {
    const w = await seedWorld();
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');
    await respondFor(customer).accept(sent.versionId, key(), SIGNED);
    const doc = await uploadAs(customer, sent.versionId);
    await scan(doc);

    expect(
      await failure(
        evidenceFor(withoutUpload(customer)).add(sent.versionId, key(), {
          evidence: [{ kind: 'purchase_order', documentIds: [doc] }],
        }),
      ),
    ).toEqual({ status: 403, code: 'forbidden' });
    expect(await fileRows(w, sent.versionId)).toEqual([]);
  });

  it('the view of a sent version lists what the policy needs beyond the signed quote', async () => {
    const w = await seedWorld();
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');

    await setPolicy(w, 'both');
    const both = await serviceFor(customer).get(sent.versionId);
    expect(both.evidenceNeeded).toEqual(['contract', 'purchase_order']);
    expect(both.contractToSign).toBeNull();
    await setPolicy(w, 'signed_quote');
    expect((await serviceFor(customer).get(sent.versionId)).evidenceNeeded).toEqual([]);
  });

  it('a file row cannot be changed', async () => {
    const w = await seedWorld();
    const customer = await portalCustomer(w);
    const sent = await seedQuotation(w, w.partyP, 'sent');
    const doc = await uploadAs(customer, sent.versionId);
    await scan(doc);
    await respondFor(customer).accept(sent.versionId, key(), {
      ...SIGNED,
      evidence: [{ kind: 'purchase_order', documentIds: [doc], reference: 'PO-1' }],
    });

    await expect(
      withTx(db, w.scopeA, seedActor(), (tx) =>
        tx.execute(
          sql`UPDATE app.quotation_evidence_files SET reference = 'X' WHERE version_id = ${sent.versionId}::uuid`,
        ),
      ),
    ).rejects.toThrow();
    expect(await fileRows(w, sent.versionId)).toMatchObject([{ reference: 'PO-1' }]);
  });
});
