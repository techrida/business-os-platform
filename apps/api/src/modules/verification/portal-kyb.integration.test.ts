import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import {
  CHECKLIST_ITEM_KEYS,
  ChecklistItemSchema,
  DEFAULT_ROLE_PERMISSIONS,
  PortalKybResponseSchema,
  PortalKybUploadResponseSchema,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
  verificationCases,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import { RoleCache } from '../../platform/authz/role-cache';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { SignedLinks } from '../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../platform/documents/storage.adapter';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { PortalKybService } from './portal-kyb.service';
import { VerificationService } from './verification.service';
import type { VerificationCaller } from './verification.caller';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'portal-kyb-integration-secret-0123456789abcdef';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let scope: TxScope;
let idpOrgId: string;
let reviewerUserId: string;
let documentsService: DocumentsService;
let audit: AuditService;
let service: PortalKybService;
let storageRoot: string;
let currentPrincipal: Principal | null = null;

const caller = {
  current: () => {
    if (currentPrincipal === null) throw new Error('no principal');
    return {
      scope,
      actor: {
        kind: 'user' as const,
        id: currentPrincipal.userId,
        correlationId: 'test-corr',
      } satisfies Actor,
      principal: currentPrincipal,
    };
  },
} as VerificationCaller;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

function principalFor(
  options:
    | {
        kind: 'customer';
        userId: string;
        partyId: string;
        partyIdpOrgId: string;
        role: 'customer_admin' | 'customer_user';
        scope?: TxScope;
      }
    | { kind: 'vendor'; userId: string; partyId: string; partyIdpOrgId: string; scope?: TxScope }
    | { kind: 'staff'; userId: string; role: RoleKey },
): Principal {
  if (options.kind === 'staff') {
    return {
      userId: options.userId,
      zitadelUserId: `z-${options.userId}`,
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId,
      roles: [options.role],
      departmentId: null,
      status: 'active',
      grants: grantsOf(options.role),
    };
  }
  const target = options.scope ?? scope;
  return {
    userId: options.userId,
    zitadelUserId: `z-${options.userId}`,
    ...target,
    orgKind: options.kind,
    partyId: options.partyId,
    idpOrgId: options.partyIdpOrgId,
    roles: options.kind === 'customer' ? [options.role] : ['vendor_user'],
    departmentId: null,
    status: 'active',
    grants: grantsOf(options.kind === 'customer' ? options.role : 'vendor_user'),
  };
}

function asPrincipal<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  currentPrincipal = p;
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

interface CustomerWorld {
  partyId: string;
  userId: string;
  admin: Principal;
  user: Principal;
}

async function newCustomerWorld(): Promise<CustomerWorld> {
  const party = await createParty(appPool, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    kind: 'customer',
  });
  const portal = await createPortalUser(appPool, {
    tenantId: scope.tenantId,
    idpOrgId: party.idpOrgId,
  });
  await withTx(db, scope, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.customers (id, tenant_id, relationship)
          VALUES (${party.partyId}, ${scope.tenantId}, 'prospect')`,
    );
  });
  return {
    partyId: party.partyId,
    userId: portal.userId,
    admin: principalFor({
      kind: 'customer',
      userId: portal.userId,
      partyId: party.partyId,
      partyIdpOrgId: party.idpOrgId,
      role: 'customer_admin',
    }),
    user: principalFor({
      kind: 'customer',
      userId: portal.userId,
      partyId: party.partyId,
      partyIdpOrgId: party.idpOrgId,
      role: 'customer_user',
    }),
  };
}

async function uploadAs(
  p: Principal,
  docType: (typeof CHECKLIST_ITEM_KEYS)[number],
  over: { filename?: string; contentType?: string; sizeBytes?: number; stream?: Readable } = {},
) {
  const bytes = over.sizeBytes ?? PDF.length;
  return asPrincipal(p, () =>
    service.upload({
      docType,
      filename: over.filename ?? 'document.pdf',
      contentType: over.contentType ?? 'application/pdf',
      sizeBytes: bytes,
      stream: over.stream ?? Readable.from(PDF),
    }),
  );
}

async function caseOf(partyId: string) {
  const { rows } = await ownerPool.query<{
    id: string;
    status: string;
    checklist: unknown;
    review_round: number;
    submitted_by_user_id: string | null;
    submitted_at: Date | null;
    reviewer_user_id: string | null;
    decided_at: Date | null;
    reason: string | null;
  }>(
    `SELECT id, status, checklist, review_round, submitted_by_user_id, submitted_at,
            reviewer_user_id, decided_at, reason
       FROM app.verification_cases WHERE tenant_id = $1 AND party_id = $2`,
    [scope.tenantId, partyId],
  );
  return rows[0];
}

async function setCaseStatus(
  partyId: string,
  status: 'approved' | 'rejected',
  reason: string | null = null,
): Promise<void> {
  const row = await caseOf(partyId);
  const checklist = ChecklistItemSchema.array()
    .parse(row!.checklist)
    .map((item) => ({
      ...item,
      status: item.documentId === null ? ('missing' as const) : ('accepted' as const),
    }));
  await withTx(db, scope, systemActor('test'), async (tx) => {
    await tx
      .update(verificationCases)
      .set({
        status,
        checklist,
        reviewerUserId: reviewerUserId,
        decidedAt: new Date(),
        reason,
        submittedByUserId: row!.submitted_by_user_id,
        submittedAt: row!.submitted_at ?? new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(eq(verificationCases.tenantId, scope.tenantId), eq(verificationCases.partyId, partyId)),
      );
  });
}

async function domainEvents(caseId: string): Promise<{ action: string; meta: unknown }[]> {
  const { rows } = await ownerPool.query<{ action: string; meta: unknown }>(
    `SELECT action, meta FROM audit.audit_events
      WHERE entity_type = 'verification_case' AND entity_id = $1 ORDER BY id`,
    [caseId],
  );
  return rows;
}

async function readAll(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(chunk);
  return Buffer.concat(chunks);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin.end();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await bosAdmin.end();

  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 4 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  idpOrgId = tenant.idpOrgId;
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  reviewerUserId = (await createStaffUser(appPool, { ...scope, idpOrgId, roleKeys: ['founder'] }))
    .userId;
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-portal-kyb-it-'));
  const storage = new DiskStorageAdapter(storageRoot);
  const authz = new AuthzService(db, new RoleCache(db));
  audit = new AuditService(db);
  const queue = { add: vi.fn().mockResolvedValue({}) } as unknown as Queue;
  documentsService = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, { claim: () => Promise.resolve(true) }),
    queue,
    authz,
    audit,
    'off',
  );
  const verification = new VerificationService(db, documentsService, authz, audit, caller);
  verification.onModuleInit();
  service = new PortalKybService(db, documentsService, audit, caller);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot !== undefined) await rm(storageRoot, { recursive: true, force: true });
});

describe('authorization', () => {
  it('refuses customer_user, vendor and staff callers on every route', async () => {
    const world = await newCustomerWorld();
    const vendor = principalFor({
      kind: 'vendor',
      userId: randomUUID(),
      partyId: randomUUID(),
      partyIdpOrgId: randomUUID(),
    });
    const staff = principalFor({ kind: 'staff', userId: reviewerUserId, role: 'founder' });
    for (const p of [world.user, vendor, staff]) {
      await expect(asPrincipal(p, () => service.get())).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        asPrincipal(p, () =>
          service.upload({
            docType: 'registration_certificate',
            filename: 'doc.pdf',
            contentType: 'application/pdf',
            sizeBytes: PDF.length,
            stream: Readable.from(PDF),
          }),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(asPrincipal(p, () => service.file(randomUUID()))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
  });
});

describe('GET /v1/portal/kyb', () => {
  it('shows the default customer checklist before any case exists', async () => {
    const world = await newCustomerWorld();
    const view = PortalKybResponseSchema.parse(await asPrincipal(world.admin, () => service.get()));
    expect(view).toEqual({
      status: null,
      checklist: [
        {
          key: 'registration_certificate',
          required: true,
          status: 'missing',
          documentId: null,
          expiresOn: null,
          rejectionReason: null,
        },
        {
          key: 'pan_vat_certificate',
          required: true,
          status: 'missing',
          documentId: null,
          expiresOn: null,
          rejectionReason: null,
        },
        {
          key: 'authorised_signatory_id',
          required: true,
          status: 'missing',
          documentId: null,
          expiresOn: null,
          rejectionReason: null,
        },
        {
          key: 'address_proof',
          required: false,
          status: 'missing',
          documentId: null,
          expiresOn: null,
          rejectionReason: null,
        },
        {
          key: 'other',
          required: false,
          status: 'missing',
          documentId: null,
          expiresOn: null,
          rejectionReason: null,
        },
      ],
      documents: [],
      decisionNote: null,
    });
  });
});

describe('POST /v1/portal/kyb/documents', () => {
  it('auto-creates a submitted customer case, stores the document and exposes it to the portal', async () => {
    const world = await newCustomerWorld();
    const uploaded = PortalKybUploadResponseSchema.parse(
      await uploadAs(world.admin, 'registration_certificate', { filename: 'certificate.pdf' }),
    );
    expect(uploaded).toMatchObject({
      docType: 'registration_certificate',
      filename: 'certificate.pdf',
      status: 'clean',
      caseStatus: 'submitted',
      resetForReverification: false,
    });
    const row = await caseOf(world.partyId);
    expect(row).toMatchObject({
      status: 'submitted',
      review_round: 1,
      submitted_by_user_id: world.userId,
      reviewer_user_id: null,
      decided_at: null,
      reason: null,
    });
    expect(row?.submitted_at).toBeInstanceOf(Date);
    const items = ChecklistItemSchema.array().parse(row?.checklist);
    expect(items.find((item) => item.key === 'registration_certificate')).toMatchObject({
      status: 'provided',
      documentId: uploaded.documentId,
      evidence: {
        documentId: uploaded.documentId,
        documentVersionId: uploaded.versionId,
        versionNumber: 1,
        expiresOn: null,
      },
    });

    const view = PortalKybResponseSchema.parse(await asPrincipal(world.admin, () => service.get()));
    expect(view.status).toBe('submitted');
    expect(view.documents).toEqual([
      {
        documentId: uploaded.documentId,
        documentVersionId: uploaded.versionId,
        docType: 'registration_certificate',
        filename: 'certificate.pdf',
        uploadedAt: uploaded.uploadedAt,
        status: 'clean',
        reviewStatus: 'provided',
        rejectionReason: null,
      },
    ]);
    expect(view.checklist.find((item) => item.key === 'registration_certificate')).toMatchObject({
      status: 'provided',
      documentId: uploaded.documentId,
    });
    const events = await domainEvents(row!.id);
    expect(events.map((event) => event.action)).toEqual(
      expect.arrayContaining(['verification.created', 'verification.checklist_updated']),
    );
  });

  it('keeps the case in review and updates a second document while submitted', async () => {
    const world = await newCustomerWorld();
    const first = await uploadAs(world.admin, 'registration_certificate');
    const second = await uploadAs(world.admin, 'pan_vat_certificate', { filename: 'pan.pdf' });
    expect(second.caseStatus).toBe('submitted');
    expect(second.resetForReverification).toBe(false);
    const row = await caseOf(world.partyId);
    expect(row?.review_round).toBe(1);
    const items = ChecklistItemSchema.array().parse(row?.checklist);
    expect(items.find((item) => item.key === 'registration_certificate')?.documentId).toBe(
      first.documentId,
    );
    expect(items.find((item) => item.key === 'pan_vat_certificate')).toMatchObject({
      status: 'provided',
      documentId: second.documentId,
    });
    const view = PortalKybResponseSchema.parse(await asPrincipal(world.admin, () => service.get()));
    expect(view.documents).toHaveLength(2);
  });

  it('resets an approved case to under review and re-binds every document for a new review round', async () => {
    const world = await newCustomerWorld();
    const first = await uploadAs(world.admin, 'registration_certificate');
    const second = await uploadAs(world.admin, 'pan_vat_certificate', { filename: 'pan.pdf' });
    await setCaseStatus(world.partyId, 'approved');
    const before = await caseOf(world.partyId);

    const replacement = PortalKybUploadResponseSchema.parse(
      await uploadAs(world.admin, 'registration_certificate', {
        filename: 'registration-v2.pdf',
      }),
    );
    expect(replacement.caseStatus).toBe('submitted');
    expect(replacement.resetForReverification).toBe(true);

    const row = await caseOf(world.partyId);
    expect(row).toMatchObject({
      status: 'submitted',
      review_round: (before?.review_round ?? 0) + 1,
      submitted_by_user_id: world.userId,
      reviewer_user_id: null,
      decided_at: null,
      reason: null,
    });
    const items = ChecklistItemSchema.array().parse(row?.checklist);
    const registration = items.find((item) => item.key === 'registration_certificate');
    expect(registration).toMatchObject({
      status: 'provided',
      documentId: replacement.documentId,
      expiresOn: null,
      review: null,
      evidence: {
        documentId: replacement.documentId,
        documentVersionId: replacement.versionId,
        versionNumber: 1,
        expiresOn: null,
      },
    });
    const pan = items.find((item) => item.key === 'pan_vat_certificate');
    expect(pan).toMatchObject({
      status: 'provided',
      documentId: second.documentId,
      review: null,
      evidence: {
        documentId: second.documentId,
        documentVersionId: second.versionId,
        versionNumber: 1,
        expiresOn: null,
      },
    });
    expect(first.documentId).not.toBe(replacement.documentId);

    const events = await domainEvents(row!.id);
    const recheck = events.findLast((event) => event.action === 'verification.checklist_updated');
    expect(recheck?.meta).toMatchObject({
      key: 'registration_certificate',
      documentId: replacement.documentId,
      via: 'portal',
      previousStatus: 'approved',
      status: 'submitted',
      resetForReverification: true,
    });
  });

  it('resets a rejected case to under review and marks the replacement pending verification', async () => {
    const world = await newCustomerWorld();
    await uploadAs(world.admin, 'registration_certificate');
    await setCaseStatus(world.partyId, 'rejected', 'Certificate is unreadable');
    const before = await caseOf(world.partyId);

    const replacement = PortalKybUploadResponseSchema.parse(
      await uploadAs(world.admin, 'address_proof', { filename: 'address.pdf' }),
    );
    expect(replacement.caseStatus).toBe('submitted');
    expect(replacement.resetForReverification).toBe(true);

    const row = await caseOf(world.partyId);
    expect(row).toMatchObject({
      status: 'submitted',
      review_round: (before?.review_round ?? 0) + 1,
      submitted_by_user_id: world.userId,
      reviewer_user_id: null,
      decided_at: null,
      reason: null,
    });
    const items = ChecklistItemSchema.array().parse(row?.checklist);
    expect(items.find((item) => item.key === 'address_proof')).toMatchObject({
      status: 'provided',
      documentId: replacement.documentId,
      review: null,
    });
    const view = PortalKybResponseSchema.parse(await asPrincipal(world.admin, () => service.get()));
    expect(view.status).toBe('submitted');
    expect(view.decisionNote).toBeNull();
  });

  it('refuses an expired or withdrawn case and validates the file before writing a case', async () => {
    const world = await newCustomerWorld();
    await uploadAs(world.admin, 'registration_certificate');
    const row = await caseOf(world.partyId);
    await withTx(db, scope, systemActor('test'), async (tx) => {
      await tx
        .update(verificationCases)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(
          and(
            eq(verificationCases.tenantId, scope.tenantId),
            eq(verificationCases.partyId, world.partyId),
          ),
        );
    });
    expect(row?.status).toBe('submitted');
    await expect(uploadAs(world.admin, 'pan_vat_certificate')).rejects.toBeInstanceOf(
      ConflictException,
    );

    const fresh = await newCustomerWorld();
    await expect(
      uploadAs(fresh.admin, 'pan_vat_certificate', { contentType: 'application/json' }),
    ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
    expect(await caseOf(fresh.partyId)).toBeUndefined();
    await expect(
      uploadAs(fresh.admin, 'pan_certificate' as (typeof CHECKLIST_ITEM_KEYS)[number]),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(
      uploadAs(fresh.admin, 'registration_certificate', { sizeBytes: 0 }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      uploadAs(fresh.admin, 'registration_certificate', { sizeBytes: 30_000_000 }),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(await caseOf(fresh.partyId)).toBeUndefined();
  });
});

describe('GET /v1/portal/kyb/documents/:documentId/file', () => {
  it('streams a clean document only to its own customer admin', async () => {
    const world = await newCustomerWorld();
    const uploaded = await uploadAs(world.admin, 'registration_certificate', {
      filename: 'certificate.pdf',
    });
    const file = await asPrincipal(world.admin, () => service.file(uploaded.documentId));
    expect(file.filename).toBe('certificate.pdf');
    expect(file.mime).toBe('application/pdf');
    expect(file.size).toBe(PDF.length);
    expect(await readAll(file.stream)).toEqual(PDF);

    const other = await newCustomerWorld();
    await expect(
      asPrincipal(other.admin, () => service.file(uploaded.documentId)),
    ).rejects.toMatchObject({ status: 404 });
    await expect(asPrincipal(other.admin, () => service.file(randomUUID()))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(asPrincipal(other.admin, () => service.file('not-a-uuid'))).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
